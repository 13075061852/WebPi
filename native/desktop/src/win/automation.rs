//! Cache requests are reusable, but observed elements and field values are
//! never retained. Basic inspection does not request value patterns.
use crate::trim;
use serde_json::{json, Value};
use windows::core::Result;
use windows::Win32::{
    Foundation::{E_ABORT, E_ACCESSDENIED, HWND, RECT, S_OK},
    System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    },
    UI::Accessibility::{
        AutomationElementMode_None, CUIAutomation8, IUIAutomation2, IUIAutomationCacheRequest,
        IUIAutomationElement, IUIAutomationValuePattern, TreeScope_Descendants, TreeScope_Subtree,
        UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ClassNamePropertyId,
        UIA_ControlTypePropertyId, UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId,
        UIA_IsPasswordPropertyId, UIA_NamePropertyId, UIA_NativeWindowHandlePropertyId,
        UIA_ValuePatternId,
    },
};

pub(crate) mod actions;
pub(crate) mod full;
mod owner;
mod paint;
use owner::Owner;

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

pub struct Reader {
    client: IUIAutomation2,
    request: IUIAutomationCacheRequest,
    basic: IUIAutomationCacheRequest,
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
                UIA_ControlTypePropertyId,
                UIA_AutomationIdPropertyId,
            ] {
                request.AddProperty(property)?;
            }
            let basic = request.Clone()?;
            basic.SetAutomationElementMode(AutomationElementMode_None)?;
            for property in [UIA_BoundingRectanglePropertyId, UIA_IsEnabledPropertyId] {
                basic.AddProperty(property)?;
            }
            // Cache support for ValuePattern, not the values themselves.
            request.AddPattern(UIA_ValuePatternId)?;
            Ok(Self {
                client,
                request,
                basic,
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
            check_root(&root, hwnd)?;
            descendants(&root, &|value| trim(value) == text, 20, &mut 4096)
        }
    }

    pub fn verify_text(&self, hwnd: HWND, text: &str, depth: usize) -> Result<bool> {
        unsafe {
            let root = self
                .client
                .ElementFromHandleBuildCache(hwnd, &self.request)?;
            check_root(&root, hwnd)?;
            // An inaccessible or empty provider cannot establish an absent
            // baseline. The owner must verify it before starting the drag.
            let mut budget = 4096;
            let seen = descendants(&root, &|value| value.contains(text), depth, &mut budget)?;
            if budget == 4096 {
                return Err(E_ABORT.into());
            }
            Ok(seen)
        }
    }

    pub fn inspect(&self, hwnd: HWND, depth: usize) -> Result<Vec<Value>> {
        unsafe {
            let root = self.client.ElementFromHandleBuildCache(hwnd, &self.basic)?;
            check_root(&root, hwnd)?;
            basic_children(&root, depth, &mut 4096, &mut 512_000)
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
    ) -> Result<Owner> {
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
            let mut path = Vec::new();
            for _ in 0..=32 {
                if node.CurrentIsOffscreen()?.as_bool()
                    || node.CurrentIsPassword()?.as_bool()
                    || node
                        .CurrentClassName()?
                        .to_string()
                        .eq_ignore_ascii_case("PasswordBox")
                {
                    return Err(E_ABORT.into());
                }
                let native = node.CurrentNativeWindowHandle()?;
                let process = node.CurrentProcessId()? as u32;
                if self.client.CompareElements(&node, root)?.as_bool() {
                    if native != hwnd || process != pid {
                        return Err(E_ABORT.into());
                    }
                    let mut owner = Owner::root(hwnd, pid);
                    for (child, child_pid) in path.into_iter().rev() {
                        owner = owner.child(child, child_pid).ok_or(E_ABORT)?;
                    }
                    if !owner.accepts_target(field.CurrentNativeWindowHandle()?) || !owner.live() {
                        return Err(E_ABORT.into());
                    }
                    return Ok(owner);
                }
                path.push((native, process));
                node = walker.GetParentElement(&node)?;
            }
            Err(E_ABORT.into())
        }
    }
}

fn check_root(root: &IUIAutomationElement, hwnd: HWND) -> Result<()> {
    // An explicit privacy/visibility veto is terminal.
    if unsafe { root.CachedNativeWindowHandle()? } != hwnd || !visible(root)? {
        return Err(E_ACCESSDENIED.into());
    }
    Ok(())
}

fn visible(node: &IUIAutomationElement) -> Result<bool> {
    unsafe {
        Ok(!node.CachedIsOffscreen()?.as_bool()
            && !node.CachedIsPassword()?.as_bool()
            && !node
                .CachedClassName()?
                .to_string()
                .eq_ignore_ascii_case("PasswordBox")
            && !(control_type(node.CachedControlType()?.0) == "Edit"
                && (sensitive(&node.CachedName()?.to_string())
                    || sensitive(&node.CachedAutomationId()?.to_string()))))
    }
}

// Exclude the window title and hidden/protected subtrees.
// waitFor matches whole trimmed labels; a drop verifies a literal substring.
fn descendants(
    parent: &IUIAutomationElement,
    matches: &impl Fn(&str) -> bool,
    depth: usize,
    budget: &mut usize,
) -> Result<bool> {
    unsafe {
        if depth == 0 {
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
            if !visible(&child)? {
                continue;
            }
            if matches(&child.CachedName()?.to_string()) {
                return Ok(true);
            }
            if let Ok(pattern) =
                child.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                if !child.CurrentIsPassword()?.as_bool()
                    && matches(&pattern.CurrentValue()?.to_string())
                {
                    return Ok(true);
                }
            }
            if descendants(&child, matches, depth - 1, budget)? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

// Windows UIA control IDs are contiguous from Button (50000) to AppBar.
fn control_type(id: i32) -> &'static str {
    const TYPES: &[&str] = &[
        "Button",
        "Calendar",
        "CheckBox",
        "ComboBox",
        "Edit",
        "Hyperlink",
        "Image",
        "ListItem",
        "List",
        "Menu",
        "MenuBar",
        "MenuItem",
        "ProgressBar",
        "RadioButton",
        "ScrollBar",
        "Slider",
        "Spinner",
        "StatusBar",
        "Tab",
        "TabItem",
        "Text",
        "ToolBar",
        "ToolTip",
        "Tree",
        "TreeItem",
        "Custom",
        "Group",
        "Thumb",
        "DataGrid",
        "DataItem",
        "Document",
        "SplitButton",
        "Window",
        "Pane",
        "Header",
        "HeaderItem",
        "Table",
        "TitleBar",
        "Separator",
        "SemanticZoom",
        "AppBar",
    ];
    TYPES
        .get(id.wrapping_sub(50000) as usize)
        .copied()
        .unwrap_or("Custom")
}

fn basic_children(
    parent: &IUIAutomationElement,
    depth: usize,
    nodes: &mut usize,
    bytes: &mut usize,
) -> Result<Vec<Value>> {
    let mut output = Vec::new();
    if depth == 0 {
        return Ok(output);
    }
    unsafe {
        // The wire format omits the root. Carry a disabled root onto the
        // first level so the target cache excludes the entire branch.
        let enabled = parent.CachedIsEnabled()?.as_bool();
        let children = match parent.GetCachedChildren() {
            Ok(children) => children,
            Err(error) if error.code() == S_OK => return Ok(output),
            Err(error) => return Err(error),
        };
        for index in 0..children.Length()? {
            *nodes = nodes.checked_sub(1).ok_or(E_ABORT)?;
            let item = children.GetElement(index)?;
            if !visible(&item)? {
                continue;
            }
            let kind = control_type(item.CachedControlType()?.0);
            let name = item.CachedName()?.to_string();
            *bytes = bytes.checked_sub(name.len()).ok_or(E_ABORT)?;
            let r = item.CachedBoundingRectangle()?;
            output.push(json!({
                "type": kind, "name": name, "isEnabled": enabled && item.CachedIsEnabled()?.as_bool(),
                "x": r.left, "y": r.top,
                "width": r.right.checked_sub(r.left).ok_or(E_ABORT)?,
                "height": r.bottom.checked_sub(r.top).ok_or(E_ABORT)?,
                "children": basic_children(&item, depth - 1, nodes, bytes)?,
            }));
        }
    }
    Ok(output)
}

fn sensitive(hint: &str) -> bool {
    let key = hint.to_ascii_lowercase().replace(['-', '_', ' '], "");
    [
        "password",
        "passcode",
        "apikey",
        "secret",
        "验证码",
        "口令",
        "密码",
        "密钥",
    ]
    .iter()
    .any(|part| key.contains(part))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_names_and_private_editor_hints() {
        assert_eq!(control_type(50000), "Button");
        assert_eq!(control_type(50004), "Edit");
        assert_eq!(control_type(50020), "Text");
        assert_eq!(control_type(i32::MIN), "Custom");
        assert!(sensitive("ProviderAPI_Key"));
        assert!(sensitive("请输入密码"));
        assert!(!sensitive("Document title"));
    }
}
