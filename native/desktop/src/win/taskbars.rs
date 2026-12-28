//! Taskbar bounds and occupied areas, in physical desktop pixels.
use super::{automation::Reader, Reply};
use serde_json::{json, Value};
use windows::core::w;
use windows::Win32::{
    Foundation::{HWND, RECT},
    UI::WindowsAndMessaging::{FindWindowExW, GetWindowRect, IsIconic, IsWindowVisible},
};

fn rectangle(rect: RECT) -> Value {
    json!({
        "x": rect.left, "y": rect.top,
        "width": rect.right - rect.left, "height": rect.bottom - rect.top,
    })
}

fn occupied(bar: RECT, children: Vec<RECT>) -> Vec<Value> {
    let horizontal = bar.right - bar.left >= bar.bottom - bar.top;
    let mut rects = Vec::<RECT>::new();
    for child in children {
        let clipped = RECT {
            left: child.left.max(bar.left),
            top: child.top.max(bar.top),
            right: child.right.min(bar.right),
            bottom: child.bottom.min(bar.bottom),
        };
        // Ignore empty, out-of-bounds and full-span layout containers.
        if clipped.left >= clipped.right
            || clipped.top >= clipped.bottom
            || (horizontal && clipped.left == bar.left && clipped.right == bar.right)
            || (!horizontal && clipped.top == bar.top && clipped.bottom == bar.bottom)
        {
            continue;
        }
        if !rects.iter().any(|r| {
            r.left <= clipped.left
                && r.right >= clipped.right
                && r.top <= clipped.top
                && r.bottom >= clipped.bottom
        }) {
            rects.push(clipped);
        }
    }
    rects.into_iter().map(rectangle).collect()
}

fn bounds(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
        GetWindowRect(hwnd, &mut rect).ok()?;
    }
    (rect.right.checked_sub(rect.left)? > 0 && rect.bottom.checked_sub(rect.top)? > 0)
        .then_some(rect)
}

pub(super) fn read(reader: &Reader) -> Reply {
    let mut bars = Vec::new();
    for class in [w!("Shell_TrayWnd"), w!("Shell_SecondaryTrayWnd")] {
        let mut previous = HWND::default();
        for _ in 0..32 {
            let Ok(hwnd) = (unsafe { FindWindowExW(None, previous, class, None) }) else {
                break;
            };
            previous = hwnd;
            let Some(bar) = bounds(hwnd) else { continue };
            let Ok(mut children) = reader.taskbar_children(hwnd) else {
                continue;
            };
            if children.is_empty() {
                continue;
            }
            // Third-party monitors can be visible child HWNDs without
            // accessible controls. Include their physical bounds as well.
            let mut child = HWND::default();
            for _ in 0..256 {
                let Ok(next) = (unsafe { FindWindowExW(hwnd, child, None, None) }) else {
                    break;
                };
                child = next;
                if let Some(rect) = bounds(child) {
                    children.push(rect);
                }
            }
            let items = occupied(bar, children);
            // A missing UIA tree does not mean the whole taskbar is clear.
            if !items.is_empty() && bounds(hwnd) == Some(bar) {
                let mut result = rectangle(bar);
                result["occupied"] = Value::Array(items);
                bars.push(result);
            }
        }
    }
    Ok(Value::Array(bars))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, right: i32) -> RECT {
        RECT {
            left,
            right,
            top: 1380,
            bottom: 1440,
        }
    }

    #[test]
    fn only_occupied_coordinates_are_returned() {
        let bar = rect(-2560, 0);
        let button = rect(-1670, -1615);
        let monitor = rect(-523, -311);
        let items = occupied(
            bar,
            vec![
                bar,
                rect(-3000, -2600),
                rect(-2600, -2400),
                button,
                button,
                rect(-1660, -1620),
                monitor,
                rect(-305, 15),
            ],
        );
        assert_eq!(
            items,
            vec![
                rectangle(rect(-2560, -2400)),
                rectangle(button),
                rectangle(monitor),
                json!({"x":-305,"y":1380,"width":305,"height":60}),
            ]
        );
    }
}
