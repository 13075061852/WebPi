//! Only text predicates and taskbar geometry cross the pipe. Cache requests
//! are reusable, but no observed elements or field values are retained.
use crate::trim;
use windows::core::Result;
use windows::Win32::{
    Foundation::{E_ABORT, HWND, RECT, S_OK},
    System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    },
    UI::Accessibility::{
        AutomationElementMode_None, CUIAutomation8, IUIAutomation2, IUIAutomationCacheRequest,
        IUIAutomationElement, IUIAutomationValuePattern, TreeScope_Descendants, TreeScope_Subtree,
        UIA_BoundingRectanglePropertyId, UIA_ClassNamePropertyId,
        UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId, UIA_NamePropertyId,
        UIA_NativeWindowHandlePropertyId, UIA_ValuePatternId,
    },
};

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub struct Reader {
    client: IUIAutomation2,
    request: IUIAutomationCacheRequest,
    // Last field drops after both COM interfaces on this same thread.
    _apartment: Apartment,
}

impl Reader {
    pub fn new() -> Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let apartment = Apartment;
            let client: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
            client.SetAutoSetFocus(false)?;
            // Per-provider limits. The host also bounds the entire request
            // if a provider stops responding or produces a very large tree.
            client.SetConnectionTimeout(400)?;
            client.SetTransactionTimeout(600)?;
            let request = client.CreateCacheRequest()?;
            request.SetTreeScope(TreeScope_Subtree)?;
            request.SetTreeFilter(&client.ControlViewCondition()?)?;
            for property in [
                UIA_NativeWindowHandlePropertyId,
                UIA_IsOffscreenPropertyId,
                UIA_IsPasswordPropertyId,
                UIA_ClassNamePropertyId,
                UIA_NamePropertyId,
            ] {
                request.AddProperty(property)?;
            }
            // Cache support for ValuePattern, not the values themselves.
            request.AddPattern(UIA_ValuePatternId)?;
            Ok(Self {
                client,
                request,
                _apartment: apartment,
            })
        }
    }

    // Read the shell in one batch. Never request button names, titles, values
    // or UIA patterns here, even if a text predicate used this client earlier.
    pub fn taskbar_children(&self, hwnd: HWND) -> Result<Vec<RECT>> {
        unsafe {
            let request = self.client.CreateCacheRequest()?;
            request.SetAutomationElementMode(AutomationElementMode_None)?;
            request.AddProperty(UIA_BoundingRectanglePropertyId)?;
            request.AddProperty(UIA_ClassNamePropertyId)?;
            request.AddProperty(UIA_IsOffscreenPropertyId)?;
            let root = self.client.ElementFromHandle(hwnd)?;
            let children = root.FindAllBuildCache(
                TreeScope_Descendants,
                &self.client.ControlViewCondition()?,
                &request,
            )?;
            let count = children.Length()?;
            if count > 1024 {
                return Err(E_ABORT.into());
            }
            let mut occupied = Vec::new();
            for i in 0..count {
                let item = children.GetElement(i)?;
                if item.CachedIsOffscreen()?.as_bool() {
                    continue;
                }
                // This host can report a logical width inside a physical
                // coordinate system (e.g. 2048 on a 2560px taskbar).
                match item.CachedClassName()?.to_string().as_str() {
                    "Windows.UI.Input.InputSite.WindowClass"
                    | "Taskbar.TaskbarFrameAutomationPeer" => continue,
                    _ => occupied.push(item.CachedBoundingRectangle()?),
                }
            }
            Ok(occupied)
        }
    }

    pub fn contains(&self, hwnd: HWND, text: &str) -> Result<bool> {
        unsafe {
            let root = self
                .client
                .ElementFromHandleBuildCache(hwnd, &self.request)?;
            if root.CachedNativeWindowHandle()? != hwnd {
                return Err(E_ABORT.into());
            }
            descendants(&root, text, 20, &mut 4096)
        }
    }

    // A match elsewhere in the window (including a label) cannot establish
    // that a user finished typing. Read only the currently focused editor.
    pub fn focused_text(&self, hwnd: HWND, pid: u32, text: &str) -> Result<bool> {
        unsafe {
            let root = self.client.ElementFromHandle(hwnd)?;
            let field = self.client.GetFocusedElement()?;
            self.check_focus(&root, &field, hwnd, pid)?;
            let pattern =
                field.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)?;
            if pattern.CurrentIsReadOnly()?.as_bool() || field.CurrentIsPassword()?.as_bool() {
                return Err(E_ABORT.into());
            }
            // No lossy Unicode conversion, normalization, trimming or partial match.
            let matches = pattern
                .CurrentValue()?
                .as_wide()
                .iter()
                .copied()
                .eq(text.encode_utf16());
            self.check_focus(&root, &field, hwnd, pid)?;
            Ok(matches)
        }
    }

    // UIA focus is global. Verify the entire path back to our own window,
    // including providers with virtual controls that have no child HWND.
    fn check_focus(
        &self,
        root: &IUIAutomationElement,
        field: &IUIAutomationElement,
        hwnd: HWND,
        pid: u32,
    ) -> Result<()> {
        unsafe {
            if root.CurrentNativeWindowHandle()? != hwnd
                || !field.CurrentIsEnabled()?.as_bool()
                || !field.CurrentHasKeyboardFocus()?.as_bool()
                || !self
                    .client
                    .CompareElements(field, &self.client.GetFocusedElement()?)?
                    .as_bool()
            {
                return Err(E_ABORT.into());
            }
            let walker = self.client.RawViewWalker()?;
            let mut node = field.clone();
            for _ in 0..=32 {
                if node.CurrentProcessId()? as u32 != pid
                    || node.CurrentIsOffscreen()?.as_bool()
                    || node.CurrentIsPassword()?.as_bool()
                    || node
                        .CurrentClassName()?
                        .to_string()
                        .eq_ignore_ascii_case("PasswordBox")
                {
                    return Err(E_ABORT.into());
                }
                if self.client.CompareElements(&node, root)?.as_bool() {
                    return Ok(());
                }
                node = walker.GetParentElement(&node)?;
            }
            Err(E_ABORT.into())
        }
    }
}

// Like CLI inspect --depth 20, match visible descendants, excluding the
// application window's own title. Skip entire hidden and protected subtrees.
fn descendants(
    parent: &IUIAutomationElement,
    text: &str,
    depth: usize,
    budget: &mut usize,
) -> Result<bool> {
    unsafe {
        if depth == 0
            || parent.CachedIsOffscreen()?.as_bool()
            || parent.CachedIsPassword()?.as_bool()
            || parent
                .CachedClassName()?
                .to_string()
                .eq_ignore_ascii_case("PasswordBox")
        {
            return Ok(false);
        }
        // Leaf controls may return S_OK and a null interface. The bindings
        // represent the null interface as an empty error with code S_OK.
        let children = match parent.GetCachedChildren() {
            Ok(children) => children,
            Err(error) if error.code() == S_OK => return Ok(false),
            Err(error) => return Err(error),
        };
        for i in 0..children.Length()? {
            *budget = budget.checked_sub(1).ok_or(E_ABORT)?;
            let child = children.GetElement(i)?;
            if child.CachedIsOffscreen()?.as_bool()
                || child.CachedIsPassword()?.as_bool()
                || child
                    .CachedClassName()?
                    .to_string()
                    .eq_ignore_ascii_case("PasswordBox")
            {
                continue;
            }
            if trim(&child.CachedName()?.to_string()) == text {
                return Ok(true);
            }
            if let Ok(pattern) =
                child.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                if !child.CurrentIsPassword()?.as_bool()
                    && trim(&pattern.CurrentValue()?.to_string()) == text
                {
                    return Ok(true);
                }
            }
            if descendants(&child, text, depth - 1, budget)? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
