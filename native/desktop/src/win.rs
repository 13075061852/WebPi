use super::{Reply, Request, Target};
use serde_json::{json, Value};
use windows::core::PWSTR;
use windows::Win32::{
    Foundation::{CloseHandle, BOOL, E_ACCESSDENIED, HWND, LPARAM, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED},
    System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    },
    UI::{
        HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
        WindowsAndMessaging::{
            EnumWindows, GetAncestor, GetClassNameW, GetForegroundWindow, GetWindowRect,
            GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, GA_ROOT,
        },
    },
};

mod automation;
pub(super) mod controls;
pub(super) mod frames;
mod taskbars;

fn observation_error(error: windows::core::Error) -> &'static str {
    if error.code() == E_ACCESSDENIED {
        "observation_blocked"
    } else {
        "uia_unavailable"
    }
}

pub struct Desktop {
    // Only initialized on a UIA request. Never retain an element,
    // handle, process path or window name between requests.
    automation: Option<automation::Reader>,
}

impl Desktop {
    pub fn new() -> Self {
        // Match Electron's physical-pixel geometry, including mixed-DPI desktops.
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        Self { automation: None }
    }

    pub fn run(&mut self, request: Request) -> Reply {
        match request {
            Request::List => list(),
            Request::Taskbars => taskbars::read(self.reader()?),
            Request::State(target) => {
                Ok(snapshot(HWND(target.hwnd as _), Some(&target)).unwrap_or(Value::Null))
            }
            Request::VerifyText(target, text, depth) => self.observe(&target, |reader, hwnd| {
                reader.verify_text(hwnd, text, depth).map(Value::Bool)
            }),
            Request::Inspect(target, depth) => self.observe(&target, |reader, hwnd| {
                reader.inspect(hwnd, depth).map(Value::Array)
            }),
            Request::HasText(target, text) => self.read_text(&target, |reader, hwnd| {
                reader.contains(hwnd, text).map_err(observation_error)
            }),
            Request::FocusedText(target, text) => self.read_text(&target, |reader, hwnd| {
                reader
                    .focused_text(hwnd, target.pid, text)
                    .map_err(|_| "focus_unavailable")
            }),
        }
    }

    fn reader(&mut self) -> Result<&automation::Reader, &'static str> {
        if self.automation.is_none() {
            self.automation = Some(automation::Reader::new().map_err(|_| "uia_unavailable")?);
        }
        self.automation.as_ref().ok_or("uia_unavailable")
    }

    // A drop target may be behind its source. Never focus it, and never
    // report an observation from a replaced, hidden or moved window.
    fn observe(
        &mut self,
        target: &Target,
        read: impl FnOnce(&automation::Reader, HWND) -> windows::core::Result<Value>,
    ) -> Reply {
        let hwnd = HWND(target.hwnd as _);
        let bounds = || {
            let row = snapshot(hwnd, Some(target)).ok_or("target_changed")?;
            if row["isMinimized"] != false {
                return Err("target_changed");
            }
            Ok(["x", "y", "width", "height"].map(|key| row[key].as_i64()))
        };
        let before = bounds()?;
        let reader = self.reader()?;
        reader.check_paint(target)?;
        let result = read(reader, hwnd);
        if before != bounds()? {
            return Err("target_changed");
        }
        result.map_err(observation_error)
    }

    fn read_text(
        &mut self,
        target: &Target,
        check: impl FnOnce(&automation::Reader, HWND) -> Result<bool, &'static str>,
    ) -> Reply {
        if self.automation.is_none() {
            foreground(target)?;
        }
        let reader = self.reader()?;
        let hwnd = foreground(target)?;
        reader.check_paint(target)?;
        let found = check(reader, hwnd);
        foreground(target)?;
        found.map(Value::Bool)
    }
}

fn foreground(target: &Target) -> Result<HWND, &'static str> {
    let hwnd = HWND(target.hwnd as _);
    if unsafe { GetForegroundWindow() } == hwnd
        && snapshot(hwnd, Some(target)).is_some_and(|row| row["isForeground"] == true)
    {
        Ok(hwnd)
    } else {
        Err("target_changed")
    }
}

fn process_name(pid: u32) -> Option<String> {
    // Query only the executable name, without opening process memory.
    let mut image = vec![0u16; 32768];
    let mut size = image.len() as u32;
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(image.as_mut_ptr()),
            &mut size,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
    }
    let name = image
        .get(..size as usize)?
        .rsplit(|&c| c == b'\\' as u16)
        .next()?;
    let mut name = String::from_utf16_lossy(name);
    if name.to_ascii_lowercase().ends_with(".exe") {
        name.truncate(name.len() - 4);
    }
    Some(name)
}

fn identity(hwnd: HWND) -> Option<(u32, String)> {
    let mut pid = 0;
    let mut buf = [0u16; 256];
    unsafe {
        if !IsWindowVisible(hwnd).as_bool()
            || GetAncestor(hwnd, GA_ROOT) != hwnd
            || GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0
            || pid == 0
            || pid == std::process::id()
        {
            return None;
        }
        let n = GetClassNameW(hwnd, &mut buf);
        (n > 0).then(|| (pid, String::from_utf16_lossy(&buf[..n as usize])))
    }
}

// Frame probes need the identity and physical rectangle, never the title or
// executable name. Keep the visibility checks shared with window discovery.
fn geometry(hwnd: HWND, target: Option<&Target>) -> Option<(u32, String, RECT, bool)> {
    let (pid, class) = identity(hwnd)?;
    if class == "Windows.Internal.Shell.TabProxyWindow"
        || target.is_some_and(|t| t.pid != pid || t.class != class)
    {
        return None;
    }
    let mut rect = RECT::default();
    let mut cloaked = 0u32;
    let minimized = unsafe {
        let minimized = IsIconic(hwnd).as_bool();
        // Keep minimized applications (they can be restored), unlike hidden
        // shell surfaces or applications on another virtual desktop.
        if !minimized
            && DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                (&mut cloaked as *mut u32).cast(),
                size_of::<u32>() as u32,
            )
            .is_ok()
            && cloaked != 0
        {
            return None;
        }
        GetWindowRect(hwnd, &mut rect).ok()?;
        minimized
    };
    Some((pid, class, rect, minimized))
}

fn snapshot(hwnd: HWND, target: Option<&Target>) -> Option<Value> {
    let (pid, class, rect, minimized) = geometry(hwnd, target)?;
    let mut title = [0u16; 2048];
    let len = unsafe { GetWindowTextW(hwnd, &mut title) };
    if len <= 0 && target.is_none() {
        return None;
    }
    let name = process_name(pid).unwrap_or_else(|| "unknown".to_owned());
    let (live_pid, live_class) = identity(hwnd)?;
    if live_pid != pid || live_class != class {
        return None;
    }
    Some(json!({
        "hwnd": hwnd.0 as usize, "processId": pid, "processName": name, "className": class,
        "title": String::from_utf16_lossy(&title[..len.max(0) as usize]),
        "x": rect.left, "y": rect.top, "width": rect.right.checked_sub(rect.left)?,
        "height": rect.bottom.checked_sub(rect.top)?, "isMinimized": minimized,
        "isForeground": !minimized && unsafe { GetForegroundWindow() } == hwnd,
    }))
}

fn list() -> Reply {
    unsafe extern "system" fn collect(hwnd: HWND, context: LPARAM) -> BOOL {
        // EnumWindows invokes this synchronously on the calling thread.
        let handles = unsafe { &mut *(context.0 as *mut Vec<HWND>) };
        if handles.len() >= 16384 {
            // Never return a partial enumeration as proof that an app is absent.
            return BOOL(0);
        }
        handles.push(hwnd);
        BOOL(1)
    }
    let mut handles = Vec::<HWND>::new();
    unsafe {
        EnumWindows(
            Some(collect),
            LPARAM((&mut handles as *mut Vec<HWND>) as isize),
        )
        .map_err(|_| "enumeration_failed")?;
    }
    let mut rows = Vec::new();
    for row in handles
        .into_iter()
        .filter_map(|handle| snapshot(handle, None))
    {
        if rows.len() >= 1024 {
            return Err("response_limit");
        }
        rows.push(row);
    }
    Ok(Value::Array(rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observation_denial_is_not_provider_failure() {
        assert_eq!(
            observation_error(E_ACCESSDENIED.into()),
            "observation_blocked"
        );
        assert_eq!(
            observation_error(windows::Win32::Foundation::E_ABORT.into()),
            "uia_unavailable"
        );
    }

    #[test]
    fn image_is_a_basename_without_exe_suffix() {
        let name = process_name(std::process::id()).expect("query test executable");
        assert!(!name.contains(['\\', '/']));
        assert!(!name.to_ascii_lowercase().ends_with(".exe"));
        assert!(!name.is_empty());
    }

    #[test]
    fn invalid_handle_has_no_state_and_cannot_read_text() {
        let mut engine = Desktop::new();
        let target = || Target {
            hwnd: 1,
            pid: std::process::id(),
            class: "Missing",
        };
        assert_eq!(engine.run(Request::State(target())), Ok(Value::Null));
        assert_eq!(
            engine.run(Request::Inspect(target(), 5)),
            Err("target_changed")
        );
        assert_eq!(
            engine.run(Request::VerifyText(target(), "x", 12)),
            Err("target_changed")
        );
        assert!(engine.automation.is_none());
        assert_eq!(
            engine.run(Request::HasText(target(), "Ready")),
            Err("target_changed")
        );
        assert_eq!(
            engine.run(Request::FocusedText(target(), "Ready")),
            Err("target_changed")
        );
        assert!(engine.automation.is_none());
    }
}
