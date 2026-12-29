//! Full inspection and action lookup share one control view and one selector
//! namespace. The index and COM elements live for a single request only.
use super::{check_root, control_type, sensitive, Owner, Reader};
use crate::win::controls::valid_selector;
use serde_json::{json, Value};
use std::collections::HashMap;
use windows::core::Result as ComResult;
use windows::Win32::{
    Foundation::{E_ACCESSDENIED, HWND, S_OK},
    UI::{
        Accessibility::{
            IUIAutomationElement as Element, IUIAutomationExpandCollapsePattern,
            IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern,
            IUIAutomationTogglePattern, IUIAutomationValuePattern, UIA_BoundingRectanglePropertyId,
            UIA_ExpandCollapseExpandCollapseStatePropertyId, UIA_ExpandCollapsePatternId,
            UIA_InvokePatternId, UIA_IsEnabledPropertyId, UIA_ProcessIdPropertyId,
            UIA_SelectionItemIsSelectedPropertyId, UIA_SelectionItemPatternId, UIA_TogglePatternId,
            UIA_ToggleToggleStatePropertyId, UIA_ValueIsReadOnlyPropertyId, UIA_ValuePatternId,
        },
        HiDpi::{
            GetAwarenessFromDpiAwarenessContext, GetDpiForWindow, GetWindowDpiAwarenessContext,
            DPI_AWARENESS_PER_MONITOR_AWARE, DPI_AWARENESS_SYSTEM_AWARE, DPI_AWARENESS_UNAWARE,
        },
    },
};

fn failure(error: windows::core::Error) -> &'static str {
    if error.code() == E_ACCESSDENIED {
        "blocked"
    } else {
        "unsupported"
    }
}

fn protected(field: bool, class: &str, name: &str, id: &str) -> bool {
    class.eq_ignore_ascii_case("PasswordBox") || (field && (sensitive(name) || sensitive(id)))
}

// A visible name may also be another control's AutomationId. Never resolve
// such a collision by picking the first element in enumeration order.
#[derive(Default)]
struct Aliases(HashMap<String, Option<usize>>);

impl Aliases {
    fn insert(&mut self, alias: &str, index: usize) {
        if !valid_selector(alias) {
            return;
        }
        let slot = self.0.entry(alias.to_lowercase()).or_insert(Some(index));
        if *slot != Some(index) {
            *slot = None;
        }
    }

    fn lookup(&self, alias: &str, private: bool) -> Result<usize, &'static str> {
        match self.0.get(&alias.to_lowercase()) {
            Some(Some(index)) => Ok(*index),
            Some(None) => Err("ambiguous"),
            // Never guess a partial selector or enumerate private descendants.
            None if private => Err("blocked"),
            None => Err("unsupported"),
        }
    }
}

struct Node {
    element: Element,
    owner: Option<Owner>,
    name: String,
    id: String,
    visible: bool,
    enabled: bool,
    children: Vec<usize>,
}

struct Tree {
    nodes: Vec<Node>,
    aliases: Aliases,
    private: bool,
    bytes: usize,
}

impl Tree {
    fn read(reader: &Reader, hwnd: HWND, pid: u32, full: bool) -> ComResult<Self> {
        unsafe {
            let request = reader.request.Clone()?;
            request.AddProperty(UIA_ProcessIdPropertyId)?;
            request.AddProperty(UIA_IsEnabledPropertyId)?;
            if full {
                for property in [
                    UIA_BoundingRectanglePropertyId,
                    UIA_SelectionItemIsSelectedPropertyId,
                    UIA_ToggleToggleStatePropertyId,
                    UIA_ExpandCollapseExpandCollapseStatePropertyId,
                    UIA_ValueIsReadOnlyPropertyId,
                ] {
                    request.AddProperty(property)?;
                }
                for pattern in [
                    UIA_InvokePatternId,
                    UIA_SelectionItemPatternId,
                    UIA_TogglePatternId,
                    UIA_ExpandCollapsePatternId,
                ] {
                    request.AddPattern(pattern)?;
                }
            }
            let root = reader.client.ElementFromHandleBuildCache(hwnd, &request)?;
            check_root(&root, hwnd)?;
            let mut tree = Self {
                nodes: Vec::new(),
                aliases: Aliases::default(),
                private: false,
                bytes: 512_000,
            };
            tree.add(root, Owner::root(hwnd, pid), true, true, 64)?;
            Ok(tree)
        }
    }

    // Index even beyond the requested output depth. A shallow inspect must
    // never advertise a selector which resolves to a different, deeper node.
    fn add(
        &mut self,
        element: Element,
        parent: Owner,
        visible: bool,
        enabled: bool,
        depth: usize,
    ) -> ComResult<usize> {
        let index = self.nodes.len();
        if index >= 4096 || depth == 0 {
            return Err(E_ACCESSDENIED.into());
        }
        unsafe {
            let name = element.CachedName()?.to_string();
            let id = element.CachedAutomationId()?.to_string();
            let class = element.CachedClassName()?.to_string();
            // A virtual editor can report Custom or Document instead of Edit.
            let field = control_type(element.CachedControlType()?.0) == "Edit"
                || element
                    .GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    .is_ok();
            self.bytes = self
                .bytes
                .checked_sub(name.len() + id.len() + class.len())
                .ok_or(E_ACCESSDENIED)?;
            let native = element.CachedNativeWindowHandle()?;
            let owner = parent.child(native, element.CachedProcessId()? as u32);
            let private = owner.is_none()
                || element.CachedIsPassword()?.as_bool()
                || protected(field, &class, &name, &id);
            self.private |= private;
            let visible = visible && !private && !element.CachedIsOffscreen()?.as_bool();
            let enabled = enabled && element.CachedIsEnabled()?.as_bool();
            self.aliases.insert(&id, index);
            self.aliases.insert(&name, index);
            self.nodes.push(Node {
                element: element.clone(),
                owner,
                name,
                id,
                visible: visible && owner.is_some_and(|bound| bound.accepts_target(native)),
                enabled,
                children: Vec::new(),
            });
            if private {
                return Ok(index);
            }
            let owner = owner.ok_or(E_ACCESSDENIED)?;
            let children = match element.GetCachedChildren() {
                Ok(list) => list,
                Err(e) if e.code() == S_OK => return Ok(index),
                Err(e) => return Err(e),
            };
            for i in 0..children.Length()? {
                let child =
                    self.add(children.GetElement(i)?, owner, visible, enabled, depth - 1)?;
                if self.nodes[child].visible {
                    self.nodes[index].children.push(child);
                } else if !self.nodes[child].children.is_empty() {
                    // Only a verified WinUI intermediary can have visible
                    // children without being eligible as a target itself.
                    let visible_children = std::mem::take(&mut self.nodes[child].children);
                    self.nodes[index].children.extend(visible_children);
                }
            }
        }
        Ok(index)
    }

    fn find(&self, selector: &str) -> Result<usize, &'static str> {
        let index = self.aliases.lookup(selector, self.private)?;
        self.nodes[index].visible.then_some(index).ok_or("blocked")
    }

    fn render(
        &self,
        index: usize,
        depth: usize,
        count: &mut usize,
        bytes: &mut usize,
    ) -> ComResult<Value> {
        let node = &self.nodes[index];
        if !node.visible {
            return Err(E_ACCESSDENIED.into());
        }
        *count += 1;
        let item = &node.element;
        let mut row = unsafe {
            let rect = item.CachedBoundingRectangle()?;
            json!({
                "type": control_type(item.CachedControlType()?.0),
                "isEnabled": node.enabled, "isOffscreen": false,
                "x": rect.left, "y": rect.top,
                "width": rect.right.checked_sub(rect.left).ok_or(E_ACCESSDENIED)?,
                "height": rect.bottom.checked_sub(rect.top).ok_or(E_ACCESSDENIED)?,
            })
        };
        let class = unsafe { item.CachedClassName()? }.to_string();
        for (key, value) in [
            ("name", &node.name),
            ("automationId", &node.id),
            ("className", &class),
        ] {
            if !value.is_empty() {
                row[key] = json!(value);
            }
        }
        if let Some(selector) = [&node.id, &node.name]
            .into_iter()
            .find(|s| self.find(s) == Ok(index))
        {
            row["selector"] = json!(selector);
        }
        patterns(item, node.owner.ok_or(E_ACCESSDENIED)?, &mut row, bytes)?;
        if depth > 0 && !node.children.is_empty() {
            let mut children = Vec::with_capacity(node.children.len());
            for &child in &node.children {
                children.push(self.render(child, depth - 1, count, bytes)?);
            }
            row["children"] = Value::Array(children);
        }
        Ok(row)
    }
}

fn check_live(item: &Element, owner: Owner, text: bool) -> ComResult<()> {
    unsafe {
        let native = item.CurrentNativeWindowHandle()?;
        if item.CurrentProcessId()? as u32 != owner.pid
            || !owner.accepts_target(native)
            || !owner.live()
            || item.CurrentIsOffscreen()?.as_bool()
            || item.CurrentIsPassword()?.as_bool()
            || protected(
                text || control_type(item.CurrentControlType()?.0) == "Edit",
                &item.CurrentClassName()?.to_string(),
                &item.CurrentName()?.to_string(),
                &item.CurrentAutomationId()?.to_string(),
            )
        {
            return Err(E_ACCESSDENIED.into());
        }
    }
    Ok(())
}

fn patterns(item: &Element, owner: Owner, row: &mut Value, bytes: &mut usize) -> ComResult<()> {
    unsafe {
        row["isInvokable"] = json!(item
            .GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            .is_ok());
        if let Ok(selection) =
            item.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
        {
            row["isSelectable"] = json!(true);
            if let Ok(selected) = selection.CachedIsSelected() {
                row["isSelected"] = json!(selected.as_bool());
            }
        }
        if let Ok(toggle) =
            item.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
        {
            if let Ok(state) = toggle.CachedToggleState() {
                row["toggleState"] = json!(match state.0 {
                    0 => "off",
                    1 => "on",
                    _ => "indeterminate",
                });
            }
        }
        if let Ok(expand) = item
            .GetCachedPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
        {
            if let Ok(state) = expand.CachedExpandCollapseState() {
                row["expandState"] = json!(match state.0 {
                    0 => "collapsed",
                    1 => "expanded",
                    2 => "partially-expanded",
                    _ => "leaf",
                });
            }
        }
        // Never cache Value.Value. Fetch only the requested public subtree's
        // values after a fresh provider privacy check.
        if let Ok(value) = item.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
        {
            check_live(item, owner, true)?;
            // Some providers advertise ValuePattern but don't implement every
            // property. Omit missing values; never infer an empty editor.
            if let Ok(text) = value.CurrentValue() {
                let text = text.to_string();
                *bytes = bytes.checked_sub(text.len()).ok_or(E_ACCESSDENIED)?;
                if !text.is_empty() {
                    row["value"] = json!(text);
                }
            }
            if let Ok(read_only) = value.CachedIsReadOnly() {
                row["isEditable"] = json!(!read_only.as_bool());
            }
        }
    }
    Ok(())
}

pub(crate) fn inspect(
    reader: &Reader,
    hwnd: HWND,
    pid: u32,
    depth: usize,
    selector: Option<&str>,
) -> crate::Reply {
    let tree = Tree::read(reader, hwnd, pid, true).map_err(failure)?;
    let index = selector.map_or(Ok(0), |s| tree.find(s))?;
    let mut count = 0;
    let mut bytes = tree.bytes;
    let element = tree
        .render(index, depth, &mut count, &mut bytes)
        .map_err(failure)?;
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    if dpi == 0 {
        return Err("target_changed");
    }
    let awareness =
        match unsafe { GetAwarenessFromDpiAwarenessContext(GetWindowDpiAwarenessContext(hwnd)) } {
            DPI_AWARENESS_PER_MONITOR_AWARE => "per-monitor-aware",
            DPI_AWARENESS_SYSTEM_AWARE => "system-aware",
            DPI_AWARENESS_UNAWARE => "unaware",
            _ => "unknown",
        };
    Ok(json!({
        "depth": depth, "interactive": false, "hideDisabled": false, "hideOffscreen": false,
        "windows": [{
            "hwnd": hwnd.0 as usize, "title": tree.nodes[0].name,
            "windowDpi": dpi, "scale": dpi as f64 / 96.0, "dpiAwareness": awareness,
            "coordinateSpace": "physical-screen-pixels", "elementCount": count,
            "elements": [element],
        }]
    }))
}

pub(super) fn resolve(
    reader: &Reader,
    hwnd: HWND,
    pid: u32,
    selector: &str,
    fill: bool,
) -> Result<(Element, Owner), &'static str> {
    // A partially read control tree cannot establish a safe write target.
    let tree = Tree::read(reader, hwnd, pid, false).map_err(|_| "blocked")?;
    let node = &tree.nodes[tree.find(selector)?];
    let item = &node.element;
    if !node.enabled
        || !unsafe { item.CurrentIsEnabled() }
            .map_err(|_| "blocked")?
            .as_bool()
    {
        return Err("blocked");
    }
    let owner = node.owner.ok_or("blocked")?;
    check_live(item, owner, fill).map_err(|_| "blocked")?;
    Ok((item.clone(), owner))
}

pub(super) fn focused(
    reader: &Reader,
    hwnd: HWND,
    pid: u32,
) -> Result<(Element, Owner), &'static str> {
    unsafe {
        let root = reader
            .client
            .ElementFromHandle(hwnd)
            .map_err(|_| "blocked")?;
        let field = reader.client.GetFocusedElement().map_err(|_| "blocked")?;
        let owner = reader
            .check_focus(&root, &field, hwnd, pid)
            .map_err(|_| "blocked")?;
        check_live(&field, owner, true).map_err(|_| "blocked")?;
        Ok((field, owner))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aliases_require_a_unique_target_across_names_and_ids() {
        let mut names = Aliases::default();
        names.insert("Apply", 1);
        names.insert("apply", 1);
        assert_eq!(names.lookup("APPLY", true), Ok(1));
        names.insert("Apply", 2);
        names.insert("Apply", 1);
        assert_eq!(names.lookup("Apply", false), Err("ambiguous"));
        assert_eq!(names.lookup("btn-old", false), Err("unsupported"));
        assert_eq!(names.lookup("btn-old", true), Err("blocked"));
    }

    #[test]
    fn advertised_selectors_must_survive_the_host_literal_guard() {
        let mut names = Aliases::default();
        for bad in [
            "",
            "\u{feff} ",
            "\t--quiet",
            "a\nb",
            "a\0b",
            &"🚀".repeat(101),
        ] {
            names.insert(bad, 0);
        }
        assert!(names.0.is_empty());
        for prefix in [" @file", "/h", "--quiet"] {
            names.insert(prefix, 2);
            assert_eq!(names.lookup(prefix, false), Ok(2));
        }
        let longest = "🚀".repeat(100);
        names.insert(&longest, 1);
        assert_eq!(names.lookup(&longest, false), Ok(1));
        assert_eq!(names.0.len(), 4);
    }

    #[test]
    fn do_not_read_values_for_private_controls() {
        assert!(protected(false, "passwordBOX", "", ""));
        assert!(protected(true, "", "请输入密码", ""));
        assert!(protected(true, "", "", "API-Key"));
        assert!(!protected(false, "", "Reset password", ""));
        assert_eq!(failure(E_ACCESSDENIED.into()), "blocked");
    }
}
