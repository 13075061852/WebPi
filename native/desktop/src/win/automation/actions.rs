//! A prepared operation owns exactly one UIA element for the duration of
//! the host's authorization handshake. Only consuming it can deliver input.
use super::{full, Owner, Reader};
use serde_json::json;
use windows::core::{Error, BSTR};
use windows::Win32::{
    Foundation::{E_NOINTERFACE, E_NOTIMPL, HWND, LPARAM, RECT, S_OK, WPARAM},
    UI::{
        Accessibility::{
            ExpandCollapseState, ExpandCollapseState_Collapsed, ExpandCollapseState_Expanded,
            ExpandCollapseState_PartiallyExpanded, IUIAutomationElement,
            IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern,
            IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
            IUIAutomationValuePattern, ToggleState, ToggleState_Off, ToggleState_On,
            UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_ExpandCollapsePatternId,
            UIA_InvokePatternId, UIA_SelectionItemPatternId, UIA_TogglePatternId,
            UIA_ValuePatternId, UIA_E_NOTSUPPORTED,
        },
        Controls::EM_REPLACESEL,
        Input::KeyboardAndMouse::{GetLastInputInfo, IsWindowEnabled, LASTINPUTINFO},
        WindowsAndMessaging::{
            GetAncestor, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowLongW,
            GetWindowRect, GetWindowThreadProcessId, IsWindowUnicode, IsWindowVisible,
            PostMessageW, SendMessageTimeoutW, ES_MULTILINE, ES_PASSWORD, ES_READONLY, GA_ROOT,
            GUITHREADINFO, GWL_STYLE, SMTO_ABORTIFHUNG, SMTO_ERRORONEXIT, WM_CHAR,
        },
    },
};

type Checked<T> = Result<T, &'static str>;
const BLOCKED: &str = "blocked";
const UNCERTAIN: &str = "action_uncertain";

// Only an explicitly unsupported interface is a missing capability.
// Never treat stale, inaccessible or failed providers as alternative targets.
fn pattern_error(error: Error) -> &'static str {
    let code = error.code();
    if matches!(code, S_OK | E_NOINTERFACE | E_NOTIMPL) || code.0 as u32 == UIA_E_NOTSUPPORTED {
        "unsupported"
    } else {
        BLOCKED
    }
}

#[derive(PartialEq)]
struct Guard {
    hwnd: HWND,
    pid: u32,
    foreground: HWND,
    rect: RECT,
    focus: HWND,
    input: u32,
}

impl Guard {
    fn capture(hwnd: HWND, pid: u32, foreground: HWND) -> Checked<Self> {
        let mut info = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        let mut last = LASTINPUTINFO {
            cbSize: size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        let mut rect = RECT::default();
        let mut owner = 0;
        unsafe {
            if !GetLastInputInfo(&mut last).as_bool()
                || GetForegroundWindow() != foreground
                || GetWindowThreadProcessId(hwnd, Some(&mut owner)) == 0
                || owner != pid
                || !IsWindowEnabled(hwnd).as_bool()
                || !IsWindowVisible(hwnd).as_bool()
                || GetWindowRect(hwnd, &mut rect).is_err()
                || GetGUIThreadInfo(0, &mut info).is_err()
                || info.hwndActive != foreground
            {
                return Err(BLOCKED);
            }
        }
        Ok(Self {
            hwnd,
            pid,
            foreground,
            rect,
            focus: info.hwndFocus,
            input: last.dwTime,
        })
    }

    fn check(&self) -> Checked<()> {
        if Self::capture(self.hwnd, self.pid, self.foreground)? != *self {
            return Err(BLOCKED);
        }
        Ok(())
    }

    fn check_background(&self) -> Checked<()> {
        // A successful button can destroy its own window. For a background
        // action check the user's foreground, not whether the target survived.
        if self.hwnd != self.foreground && unsafe { GetForegroundWindow() } != self.foreground {
            return Err(UNCERTAIN);
        }
        Ok(())
    }

    fn check_editor(&self, bound: Owner, multiline: bool) -> Checked<()> {
        let mut owner = 0;
        let mut name = [0u16; 256];
        unsafe {
            let style = GetWindowLongW(self.focus, GWL_STYLE);
            if self.hwnd != self.foreground
                || self.focus == self.hwnd
                || self.focus != bound.anchor
                || GetWindowThreadProcessId(self.focus, Some(&mut owner)) == 0
                || owner != bound.pid
                || GetAncestor(self.focus, GA_ROOT) != self.hwnd
                || !IsWindowVisible(self.focus).as_bool()
                || !IsWindowEnabled(self.focus).as_bool()
                || style == 0
                || style & (ES_PASSWORD | ES_READONLY) != 0
            {
                return Err(BLOCKED);
            }
            let n = GetClassNameW(self.focus, &mut name);
            if n <= 0 {
                return Err(BLOCKED);
            }
            if (multiline && style & ES_MULTILINE == 0)
                || !IsWindowUnicode(self.focus).as_bool()
                || !edit_class(&String::from_utf16_lossy(&name[..n as usize]))
            {
                return Err("unsupported");
            }
        }
        self.check()
    }
}

fn edit_class(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let class = lower
        .strip_prefix("windowsforms10.")
        .and_then(|s| s.split_once(".app."))
        .map_or(lower.as_str(), |(class, _)| class);
    matches!(
        class,
        "edit" | "richedit20w" | "richedit50w" | "richeditd2d" | "richeditd2dpt"
    )
}

fn editor(
    item: &IUIAutomationElement,
    owner: Owner,
    guard: &Guard,
    multiline: bool,
) -> Checked<()> {
    let kind = unsafe { item.CurrentControlType() }.map_err(|_| BLOCKED)?;
    if kind != UIA_EditControlTypeId && kind != UIA_DocumentControlTypeId {
        return Err("unsupported");
    }
    guard.check_editor(owner, multiline)
}

// A native multiline edit expects WM_CHAR CR for one line break. Passing
// both halves of CRLF as separate characters would insert an extra break.
fn typed_text(text: &str) -> (String, bool) {
    let multiline = text.contains(['\r', '\n', '\t']);
    (text.replace("\r\n", "\r").replace('\n', "\r"), multiline)
}

fn should_toggle(state: ToggleState, on: bool) -> Checked<bool> {
    if state != ToggleState_On && state != ToggleState_Off {
        return Err(BLOCKED);
    }
    Ok((state == ToggleState_On) != on)
}

fn should_expand(state: ExpandCollapseState, expand: bool) -> Checked<bool> {
    if state == ExpandCollapseState_PartiallyExpanded {
        return Ok(true);
    }
    if state != ExpandCollapseState_Collapsed && state != ExpandCollapseState_Expanded {
        return Err(BLOCKED);
    }
    Ok((state == ExpandCollapseState_Expanded) != expand)
}

enum Operation {
    Invoke(IUIAutomationInvokePattern),
    Select(IUIAutomationSelectionItemPattern),
    Toggle(IUIAutomationTogglePattern, bool),
    Expand(IUIAutomationExpandCollapsePattern, bool),
    Fill(IUIAutomationValuePattern, BSTR),
    Type(String, bool),
}

pub(crate) struct Prepared {
    guard: Guard,
    element: IUIAutomationElement,
    owner: Owner,
    selector: String,
    action: String,
    operation: Operation,
}

fn locate(
    reader: &Reader,
    guard: &Guard,
    action: &str,
    selector: &str,
) -> Checked<(IUIAutomationElement, Owner)> {
    if action == "type" {
        full::focused(reader, guard.hwnd, guard.pid)
    } else {
        full::resolve(reader, guard.hwnd, guard.pid, selector, action == "fill")
    }
}

pub(crate) fn prepare(
    reader: &Reader,
    hwnd: HWND,
    pid: u32,
    foreground: HWND,
    selector: &str,
    action: &str,
    text: &str,
) -> Checked<Prepared> {
    let guard = Guard::capture(hwnd, pid, foreground)?;
    if hwnd != foreground {
        if action == "type" {
            return Err(BLOCKED);
        }
        // UIA may otherwise attempt to bring a provider to the foreground.
        unsafe { reader.client.SetAutoSetFocus(false) }.map_err(|_| BLOCKED)?;
    }
    let result = locate(reader, &guard, action, selector).and_then(|(element, owner)| {
        let operation = unsafe {
            match action {
                "invoke" => Operation::Invoke(
                    element
                        .GetCurrentPatternAs(UIA_InvokePatternId)
                        .map_err(pattern_error)?,
                ),
                "select" => Operation::Select(
                    element
                        .GetCurrentPatternAs(UIA_SelectionItemPatternId)
                        .map_err(pattern_error)?,
                ),
                "toggle-on" | "toggle-off" => Operation::Toggle(
                    element
                        .GetCurrentPatternAs(UIA_TogglePatternId)
                        .map_err(pattern_error)?,
                    action == "toggle-on",
                ),
                "expand" | "collapse" => Operation::Expand(
                    element
                        .GetCurrentPatternAs(UIA_ExpandCollapsePatternId)
                        .map_err(pattern_error)?,
                    action == "expand",
                ),
                "fill" => {
                    let value = element
                        .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                        .map_err(pattern_error)?;
                    if value.CurrentIsReadOnly().map_err(|_| BLOCKED)?.as_bool() {
                        return Err(BLOCKED);
                    }
                    Operation::Fill(value, BSTR::from(text))
                }
                "type" => {
                    let (text, multiline) = typed_text(text);
                    editor(&element, owner, &guard, multiline)?;
                    Operation::Type(text, multiline)
                }
                _ => return Err(BLOCKED),
            }
        };
        Ok((element, owner, operation))
    });
    // A target change takes precedence even over a missing pattern.
    guard.check()?;
    let (element, owner, operation) = result?;
    Ok(Prepared {
        guard,
        element,
        owner,
        selector: selector.to_owned(),
        action: action.to_owned(),
        operation,
    })
}

impl Prepared {
    pub(crate) fn commit(self, reader: &Reader, hwnd: HWND, pid: u32) -> crate::Reply {
        if (hwnd, pid) != (self.guard.hwnd, self.guard.pid) {
            return Err(BLOCKED);
        }
        let guard = &self.guard;
        guard.check()?;
        // A replacement can reuse a selector. Require the same live element,
        // including its ancestry, visibility and protection checks.
        let (live, owner) =
            locate(reader, guard, &self.action, &self.selector).map_err(|_| BLOCKED)?;
        let (pattern, performed) = unsafe {
            if owner != self.owner
                || !owner.live()
                || !reader
                    .client
                    .CompareElements(&self.element, &live)
                    .map_err(|_| BLOCKED)?
                    .as_bool()
            {
                return Err(BLOCKED);
            }
            match self.operation {
                Operation::Invoke(pattern) => {
                    guard.check()?;
                    pattern.Invoke().map_err(|_| UNCERTAIN)?;
                    ("InvokePattern", "invoke")
                }
                Operation::Select(pattern) => {
                    guard.check()?;
                    // The native radio-button provider may report success
                    // without changing state when UIA auto-focus is disabled.
                    // Enable it only during this committed SelectionItem call.
                    if guard.hwnd == guard.foreground {
                        reader.client.SetAutoSetFocus(true).map_err(|_| BLOCKED)?;
                        let selected = pattern.Select();
                        reader
                            .client
                            .SetAutoSetFocus(false)
                            .map_err(|_| UNCERTAIN)?;
                        selected.map_err(|_| UNCERTAIN)?;
                    } else {
                        pattern.Select().map_err(|_| UNCERTAIN)?;
                    }
                    if !pattern
                        .CurrentIsSelected()
                        .map_err(|_| UNCERTAIN)?
                        .as_bool()
                    {
                        return Err(UNCERTAIN);
                    }
                    ("SelectionItemPattern", "select")
                }
                Operation::Toggle(pattern, on) => {
                    let state = pattern.CurrentToggleState().map_err(|_| BLOCKED)?;
                    guard.check()?;
                    let change = should_toggle(state, on)?;
                    if change {
                        pattern.Toggle().map_err(|_| UNCERTAIN)?;
                        // A three-state provider may enter Indeterminate. Never
                        // send a second transition to try to force the result.
                        let after = pattern.CurrentToggleState().map_err(|_| UNCERTAIN)?;
                        if should_toggle(after, on) != Ok(false) {
                            return Err(UNCERTAIN);
                        }
                    }
                    ("TogglePattern", if change { "toggle" } else { "none" })
                }
                Operation::Expand(pattern, expand) => {
                    let state = pattern.CurrentExpandCollapseState().map_err(|_| BLOCKED)?;
                    guard.check()?;
                    let change = should_expand(state, expand)?;
                    if change {
                        if expand {
                            pattern.Expand()
                        } else {
                            pattern.Collapse()
                        }
                        .map_err(|_| UNCERTAIN)?;
                    }
                    (
                        "ExpandCollapsePattern",
                        if change { self.action.as_str() } else { "none" },
                    )
                }
                Operation::Fill(pattern, text) => {
                    if pattern.CurrentIsReadOnly().map_err(|_| BLOCKED)?.as_bool() {
                        return Err(BLOCKED);
                    }
                    guard.check()?;
                    pattern.SetValue(&text).map_err(|_| UNCERTAIN)?;
                    guard.check_background()?;
                    return Ok(json!({"performed":true}));
                }
                Operation::Type(text, multiline) => {
                    editor(&live, owner, guard, multiline)?;
                    if multiline {
                        // RichEdit consumes WM_CHAR CR without inserting a line
                        // break. Replace only the live selection, synchronously,
                        // with undo enabled. Never post a pointer or press Enter.
                        let wide: Vec<u16> = text
                            .replace('\r', "\r\n")
                            .encode_utf16()
                            .chain([0])
                            .collect();
                        guard.check_editor(owner, true)?;
                        let sent = SendMessageTimeoutW(
                            guard.focus,
                            EM_REPLACESEL,
                            WPARAM(1),
                            LPARAM(wide.as_ptr() as isize),
                            SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT,
                            650,
                            None,
                        );
                        if sent.0 == 0 {
                            return Err(UNCERTAIN);
                        }
                        return Ok(json!({"performed":true}));
                    }
                    for unit in text.encode_utf16() {
                        guard
                            .check_editor(owner, multiline)
                            .map_err(|_| UNCERTAIN)?;
                        PostMessageW(guard.focus, WM_CHAR, WPARAM(unit as usize), LPARAM(1))
                            .map_err(|_| UNCERTAIN)?;
                    }
                    return Ok(json!({"performed":true}));
                }
            }
        };
        guard.check_background()?;
        Ok(
            json!({"elementId": self.selector, "pattern": pattern, "requestedAction": self.action,
            "performedAction": performed, "hwnd": hwnd.0 as usize}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::{
        Foundation::E_ACCESSDENIED,
        UI::Accessibility::{ExpandCollapseState_LeafNode, ToggleState_Indeterminate},
    };

    #[test]
    fn toggle_and_expand_are_idempotent_and_never_cycle_unknown_states() {
        for desired in [true, false] {
            assert_eq!(should_toggle(ToggleState_On, desired), Ok(!desired));
            assert_eq!(should_toggle(ToggleState_Off, desired), Ok(desired));
            assert_eq!(
                should_toggle(ToggleState_Indeterminate, desired),
                Err(BLOCKED)
            );
            assert_eq!(
                should_expand(ExpandCollapseState_Expanded, desired),
                Ok(!desired)
            );
            assert_eq!(
                should_expand(ExpandCollapseState_Collapsed, desired),
                Ok(desired)
            );
            assert_eq!(
                should_expand(ExpandCollapseState_PartiallyExpanded, desired),
                Ok(true)
            );
            assert_eq!(
                should_expand(ExpandCollapseState_LeafNode, desired),
                Err(BLOCKED)
            );
        }
    }

    #[test]
    fn denied_patterns_are_distinct_from_missing_patterns() {
        assert_eq!(pattern_error(E_ACCESSDENIED.into()), BLOCKED);
        assert_eq!(pattern_error(E_NOINTERFACE.into()), "unsupported");
    }

    #[test]
    fn window_text_targets_only_native_editors() {
        assert!(edit_class("EDIT"));
        assert!(edit_class("WindowsForms10.EDIT.app.0.1283753_r8_ad1"));
        assert!(edit_class(
            "WindowsForms10.RichEdit50W.app.0.1283753_r8_ad1"
        ));
        assert!(edit_class("RichEditD2DPT"));
        assert!(edit_class("RichEdit20W"));
        assert!(!edit_class("RichEdit20A"));
        assert!(!edit_class("RichEditD2DPT-extra"));
        assert!(!edit_class("WindowsForms10.BUTTON.app.0"));
        assert!(!edit_class("CustomEdit"));
    }

    #[test]
    fn multiline_type_preserves_tabs_and_has_one_cr_per_line_break() {
        assert_eq!(typed_text("Hello 🐱"), ("Hello 🐱".into(), false));
        assert_eq!(typed_text("a\tb"), ("a\tb".into(), true));
        assert_eq!(typed_text("A\r\nB\nC\rD"), ("A\rB\rC\rD".into(), true));
    }
}
