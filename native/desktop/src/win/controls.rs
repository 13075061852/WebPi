//! Only this dedicated pipe supports a write. Resolve against a live control,
//! then wait for the controller to recheck its session and user handoff.
//! Never retain an element across requests, retry an action or log its text.
use super::{
    automation::{actions, full},
    geometry, Desktop, HWND, RECT,
};
use crate::{message, parse_target, positive, reply, Reply, Target};
use serde_json::Value;
use std::io::{self, BufRead, Write};
use windows::Win32::{
    Foundation::E_ACCESSDENIED,
    UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowDisplayAffinity},
};

// Bound memory even for strings consisting entirely of JSON escapes.
const MAX_TEXT: usize = 32767;
const LIMIT: usize = 200 * 1024;

#[derive(Debug)]
enum Operation<'a> {
    Inspect(usize, Option<&'a str>),
    Prepare(&'a str, &'a str, &'a str, bool),
}

pub(super) fn valid_selector(text: &str) -> bool {
    !crate::trim(text).is_empty()
        && text.encode_utf16().count() <= 200
        && !text.chars().any(char::is_control)
}

fn literal(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    if text.is_empty()
        || text.encode_utf16().count() > MAX_TEXT
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return None;
    }
    Some(text)
}

fn parse(input: &Value) -> Option<Operation<'_>> {
    let op = input["op"].as_str()?;
    // Background actions require an explicit opt-in. A foreground operation
    // can never turn into a background one if focus changes in transit.
    let background = match input.get("background") {
        None => false,
        Some(Value::Bool(true)) if matches!(op, "invoke" | "fill") => true,
        _ => return None,
    };
    let fields = input.as_object()?.len() - usize::from(background);
    let selector = || input["selector"].as_str().filter(|s| valid_selector(s));
    match (op, fields) {
        ("inspectFull", 6 | 7) => {
            let depth = input["depth"].as_u64()?;
            if !(1..=30).contains(&depth) {
                return None;
            }
            let filter = if fields == 7 { Some(selector()?) } else { None };
            Some(Operation::Inspect(depth as usize, filter))
        }
        ("invoke", 7) => {
            let pattern = input["pattern"].as_str()?;
            if !matches!(
                pattern,
                "invoke" | "select" | "toggle-on" | "toggle-off" | "expand" | "collapse"
            ) {
                return None;
            }
            Some(Operation::Prepare(pattern, selector()?, "", background))
        }
        ("fill", 7) => Some(Operation::Prepare(
            "fill",
            selector()?,
            literal(&input["text"])?,
            background,
        )),
        ("type", 6) => Some(Operation::Prepare(
            "type",
            "",
            literal(&input["text"])?,
            false,
        )),
        _ => None,
    }
}

fn bounds(target: &Target, foreground: Option<HWND>) -> Result<RECT, &'static str> {
    let hwnd = HWND(target.hwnd as _);
    let (_, _, rect, minimized) = geometry(hwnd, Some(target)).ok_or("target_changed")?;
    if minimized
        || rect.bottom <= rect.top
        || rect.right <= rect.left
        || foreground.is_some_and(|expected| unsafe { GetForegroundWindow() } != expected)
    {
        return Err("target_changed");
    }
    let mut affinity = 0;
    let status = unsafe { GetWindowDisplayAffinity(hwnd, &mut affinity) };
    if affinity != 0 || status.is_err_and(|e| e.code() == E_ACCESSDENIED) {
        return Err("blocked");
    }
    Ok(rect)
}

fn confirm(id: u64, input: &mut impl BufRead, output: &mut impl Write) -> io::Result<bool> {
    writeln!(output, "{{\"id\":{id},\"ok\":true,\"ready\":true}}")?;
    output.flush()?;
    Ok(message(input, 128)?.is_some_and(|line| {
        line.as_object().is_some_and(|fields| fields.len() == 2)
            && line["id"] == id
            && line["op"] == "commit"
    }))
}

fn run(
    desktop: &mut Desktop,
    target: Target,
    op: Operation,
    confirm: impl FnOnce() -> bool,
) -> Reply {
    let hwnd = HWND(target.hwnd as _);
    let foreground = if let Operation::Prepare(_, _, _, background) = op {
        let active = unsafe { GetForegroundWindow() };
        if active.is_invalid() || (active != hwnd) != background {
            return Err("target_changed");
        }
        Some(active)
    } else {
        None
    };
    let before = bounds(&target, foreground)?;
    let guard = || {
        if bounds(&target, foreground)? != before {
            return Err("target_changed");
        }
        Ok(())
    };
    let reader = desktop.reader()?;
    let check_popup = || {
        reader.check_paint(&target).map_err(|error| match error {
            "paint_dialog" => "paint_dialog",
            _ => "blocked",
        })
    };
    check_popup()?;
    guard()?;
    match op {
        Operation::Inspect(depth, selector) => {
            let result = full::inspect(reader, hwnd, target.pid, depth, selector);
            guard()?;
            result
        }
        Operation::Prepare(action, selector, text, _) => {
            let prepared = actions::prepare(
                reader,
                hwnd,
                target.pid,
                foreground.ok_or("target_changed")?,
                selector,
                action,
                text,
            );
            guard()?;
            let prepared = prepared?;
            if !confirm() {
                return Err("cancelled");
            }
            check_popup()?;
            guard()?;
            prepared.commit(reader, hwnd, target.pid)
        }
    }
}

pub(crate) fn serve(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut desktop = Desktop::new();
    let mut last = 0;
    while let Some(request) = message(&mut input, LIMIT)? {
        let id = positive(&request["id"]).unwrap_or(0);
        let result = match (parse_target(&request), parse(&request)) {
            (Some(target), Some(op)) if id > last => {
                last = id;
                run(&mut desktop, target, op, || {
                    confirm(id, &mut input, &mut output).unwrap_or(false)
                })
            }
            _ => Err("invalid_request"),
        };
        // A wrong or partial commit is terminal: never parse its tail as another action.
        if result == Err("cancelled") {
            return Ok(());
        }
        reply(&mut output, id, result)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn strict_control_commands_are_separate_from_read_only_protocol() {
        let mut v = json!({"id":1,"op":"invoke","hwnd":12,"processId":23,"className":"Window","selector":"note","pattern":"invoke"});
        for action in [
            "invoke",
            "select",
            "toggle-on",
            "toggle-off",
            "expand",
            "collapse",
        ] {
            v["pattern"] = json!(action);
            assert!(parse(&v).is_some());
            assert!(crate::parse(&v).is_none());
        }
        for action in ["toggle", "click", "fill", "type", "commit", ""] {
            v["pattern"] = json!(action);
            assert!(parse(&v).is_none());
        }
        v.as_object_mut().unwrap().remove("pattern");
        v["op"] = json!("fill");
        v["text"] = json!("文字");
        assert!(parse(&v).is_some());
        for valid in [" @file", "--help", "/a"] {
            v["selector"] = json!(valid);
            v["text"] = json!(valid);
            assert!(parse(&v).is_some());
        }
        for invalid in ["", "  ", "\0", "a\nb", "\t", &"a".repeat(201)] {
            v["selector"] = json!(invalid);
            assert!(parse(&v).is_none());
        }
        v["op"] = json!("type");
        assert!(parse(&v).is_none());
        v.as_object_mut().unwrap().remove("selector");
        v["text"] = json!("@literal");
        assert!(matches!(
            parse(&v),
            Some(Operation::Prepare("type", "", "@literal", false))
        ));
        v["text"] = json!("🐱".repeat(2001));
        assert!(parse(&v).is_some());
        v["text"] = json!("🐱".repeat(16384));
        assert!(parse(&v).is_none());
    }

    #[test]
    fn background_must_be_explicit_and_selector_bound() {
        let mut v = json!({"id":1,"op":"invoke","hwnd":12,"processId":23,"className":"Window","selector":"note","pattern":"invoke","background":true});
        assert!(matches!(
            parse(&v),
            Some(Operation::Prepare("invoke", "note", "", true))
        ));
        v.as_object_mut().unwrap().remove("pattern");
        v["op"] = json!("fill");
        v["text"] = json!("@literal\ttext\r\n");
        assert!(matches!(
            parse(&v),
            Some(Operation::Prepare("fill", "note", _, true))
        ));
        for invalid in [json!(false), json!(1), json!("true"), Value::Null] {
            v["background"] = invalid;
            assert!(parse(&v).is_none());
        }
        v["background"] = json!(true);
        v["op"] = json!("type");
        v.as_object_mut().unwrap().remove("selector");
        assert!(parse(&v).is_none());
        v.as_object_mut().unwrap().remove("background");
        assert!(parse(&v).is_some());
        for invalid in ["", "a\0b", "a\u{1b}b", "\u{7f}"] {
            v["text"] = json!(invalid);
            assert!(parse(&v).is_none());
        }
    }

    #[test]
    fn commit_requires_matching_id_and_complete_line() {
        let mut sink = Vec::new();
        for line in [
            "",
            "{\"id\":7,\"op\":\"commit\"}",
            "{\"id\":8,\"op\":\"commit\"}\n",
            "{\"id\":7,\"op\":\"commit\",\"selector\":\"other\"}\n",
            "{\"id\":7,\"op\":\"invoke\"}\n",
        ] {
            assert!(!confirm(7, &mut line.as_bytes(), &mut sink).unwrap());
        }
        let mut input = &b"{\"id\":7,\"op\":\"commit\"}\n"[..];
        assert!(confirm(7, &mut input, &mut sink).unwrap());
        assert!(!confirm(7, &mut input, &mut sink).unwrap());
    }
}
