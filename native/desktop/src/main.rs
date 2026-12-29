//! Private pipe helper. The default protocol is read-only. Only --uia accepts
//! control actions, with an explicit prepare/commit handshake on the same pipe.
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};

#[cfg(any(windows, test))]
mod pixels;
#[cfg(windows)]
mod system;
#[cfg(windows)]
mod win;

type Reply = Result<Value, &'static str>;
const MAX_LINE: usize = 8192;
const MAX_REPLY: usize = 4 * 1024 * 1024;

#[derive(Debug, PartialEq)]
struct Target<'a> {
    hwnd: usize,
    pid: u32,
    class: &'a str,
}

#[derive(Debug, PartialEq)]
enum Request<'a> {
    List,
    Taskbars,
    State(Target<'a>),
    HasText(Target<'a>, &'a str),
    FocusedText(Target<'a>, &'a str),
    VerifyText(Target<'a>, &'a str, usize),
    Inspect(Target<'a>, usize),
}

fn positive(n: &Value) -> Option<u64> {
    n.as_u64()
        .filter(|n| (1..=9_007_199_254_740_991).contains(n))
}

// Keep the same whitespace semantics as JavaScript's String.prototype.trim.
fn trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

fn parse_target(input: &Value) -> Option<Target<'_>> {
    let target = Target {
        hwnd: positive(&input["hwnd"])?.try_into().ok()?,
        pid: positive(&input["processId"])?.try_into().ok()?,
        class: input["className"].as_str()?,
    };
    if target.class.is_empty()
        || target.class.contains('\0')
        || target.class.encode_utf16().count() > 256
    {
        return None;
    }
    Some(target)
}

fn parse(input: &Value) -> Option<Request<'_>> {
    let fields = input.as_object()?.len();
    let op = input["op"].as_str()?;
    match (op, fields) {
        ("list", 2) => return Some(Request::List),
        ("taskbars", 2) => return Some(Request::Taskbars),
        _ => {}
    }
    let target = parse_target(input)?;
    let depth = || {
        let n = input["depth"].as_u64()?;
        (1..=30).contains(&n).then_some(n as usize)
    };
    match (op, fields) {
        ("state", 5) => Some(Request::State(target)),
        ("inspect", 6) => Some(Request::Inspect(target, depth()?)),
        ("verifyText", 7) => {
            let s = input["text"].as_str()?;
            if trim(s).is_empty() || s.contains('\0') || s.encode_utf16().count() > 200 {
                return None;
            }
            Some(Request::VerifyText(target, s, depth()?))
        }
        ("hasText", 6) => {
            let s = input["text"].as_str()?;
            if trim(s).is_empty() || s.contains('\0') || s.encode_utf16().count() > 150 {
                return None;
            }
            Some(Request::HasText(target, trim(s)))
        }
        ("focusedText", 6) => {
            // A field's spaces are meaningful, unlike a visible waitFor label.
            let s = input["text"].as_str()?;
            if s.is_empty() || s.contains('\0') || s.encode_utf16().count() > 4000 {
                return None;
            }
            Some(Request::FocusedText(target, s))
        }
        _ => None,
    }
}

fn message(input: &mut impl BufRead, limit: usize) -> io::Result<Option<Value>> {
    let mut line = Vec::new();
    let bytes = input
        .by_ref()
        .take(limit as u64 + 1)
        .read_until(b'\n', &mut line)?;
    if bytes == 0 || bytes > limit || !line.ends_with(b"\n") {
        // Don't interpret the remainder of a partial request as a new one.
        return Ok(None);
    }
    Ok(Some(serde_json::from_slice(&line).unwrap_or(Value::Null)))
}

fn reply(output: &mut impl Write, id: u64, result: Reply) -> io::Result<()> {
    let mut response = match result {
        Ok(data) => json!({ "id": id, "ok": true, "data": data }),
        Err(error) => json!({ "id": id, "ok": false, "error": error }),
    }
    .to_string();
    if response.len() + 1 > MAX_REPLY {
        response = json!({ "id": id, "ok": false, "error": "response_limit" }).to_string();
    }
    writeln!(output, "{response}")?;
    output.flush()
}

fn serve(
    mut input: impl BufRead,
    mut output: impl Write,
    mut run: impl FnMut(Request) -> Reply,
) -> io::Result<()> {
    while let Some(message) = message(&mut input, MAX_LINE)? {
        let id = positive(&message["id"]).unwrap_or(0);
        let result = match (id, parse(&message)) {
            (1.., Some(request)) => run(request),
            _ => Err("invalid_request"),
        };
        reply(&mut output, id, result)?;
    }
    Ok(())
}

fn main() -> io::Result<()> {
    #[cfg(windows)]
    if let Some(mode) = std::env::args_os().nth(1) {
        if mode == "--uia" {
            return win::controls::serve(io::stdin().lock(), io::stdout().lock());
        }
        if mode == "--system" {
            return system::serve(io::stdin().lock(), io::stdout().lock());
        }
        if mode == "--frames" {
            return win::frames::serve(io::stdin().lock(), io::stdout().lock());
        }
    }
    #[cfg(windows)]
    let mut desktop = win::Desktop::new();
    serve(io::stdin().lock(), io::stdout().lock(), |request| {
        #[cfg(windows)]
        return desktop.run(request);
        #[cfg(not(windows))]
        {
            let _ = request;
            Err("unsupported_platform")
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_depth_and_literal_drop_text() {
        let mut input =
            json!({"id":1,"op":"inspect","hwnd":7,"processId":11,"className":"Test","depth":30});
        assert!(matches!(parse(&input), Some(Request::Inspect(_, 30))));
        input["selector"] = json!("Button");
        assert!(parse(&input).is_none());
        input.as_object_mut().unwrap().remove("selector");
        input["op"] = json!("verifyText");
        assert!(parse(&input).is_none());
        input["text"] = json!(" 结果 🐱 ");
        assert!(matches!(
            parse(&input),
            Some(Request::VerifyText(_, " 结果 🐱 ", 30))
        ));
        for depth in [json!(31), json!(0), json!(1.4), json!("12")] {
            input["depth"] = depth;
            assert!(parse(&input).is_none());
        }
        input["depth"] = json!(1);
        for text in [" ", "a\0", &"🐱".repeat(101)] {
            input["text"] = json!(text);
            assert!(parse(&input).is_none());
        }
    }

    #[test]
    fn taskbars_has_no_caller_supplied_target_or_selector() {
        let mut message = json!({"id":1, "op":"taskbars"});
        assert_eq!(parse(&message), Some(Request::Taskbars));
        message["hwnd"] = json!(9);
        assert!(parse(&message).is_none());
    }

    #[test]
    fn pipe_is_ordered_and_does_not_echo_bad_input() {
        let input = concat!(
            "{\"id\":1,\"op\":\"list\"}\n",
            "private text\n",
            "{\"id\":2,\"op\":\"click\",\"text\":\"private\"}\n",
            "{\"id\":3,\"op\":\"state\",\"hwnd\":13,\"processId\":8,\"className\":\"测试\"}\r\n",
        );
        let mut output = Vec::new();
        serve(input.as_bytes(), &mut output, |request| match request {
            Request::List => Ok(json!([])),
            Request::State(Target {
                hwnd: 13,
                pid: 8,
                class: "测试",
            }) => Ok(Value::Null),
            _ => panic!("unexpected request"),
        })
        .unwrap();
        let lines: Vec<Value> = std::str::from_utf8(&output)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(
            lines,
            [
                json!({"id":1,"ok":true,"data":[]}),
                json!({"id":0,"ok":false,"error":"invalid_request"}),
                json!({"id":2,"ok":false,"error":"invalid_request"}),
                json!({"id":3,"ok":true,"data":null}),
            ]
        );
    }

    #[test]
    fn no_dispatch_for_oversized_or_incomplete_requests() {
        let request = "{\"id\":1,\"op\":\"list\"}";
        for input in [
            request.to_owned(),
            format!("{}{request}\n{request}\n", " ".repeat(MAX_LINE)),
        ] {
            let mut output = Vec::new();
            serve(input.as_bytes(), &mut output, |_| {
                panic!("must not dispatch")
            })
            .unwrap();
            assert!(output.is_empty());
        }
    }

    #[test]
    fn requires_exact_identity_and_a_short_nonempty_string() {
        let sample = json!({"id":2, "op":"hasText", "hwnd":15, "processId":2, "className":"Editor", "text":"\u{feff}\t 好 了\n"});
        assert_eq!(
            parse(&sample),
            Some(Request::HasText(
                Target {
                    hwnd: 15,
                    pid: 2,
                    class: "Editor"
                },
                "好 了"
            ))
        );
        assert_eq!(trim("\u{85}x\u{85}"), "\u{85}x\u{85}");
        for (key, value) in [
            ("hwnd", json!(0)),
            ("hwnd", json!(-1)),
            ("hwnd", json!(9007199254740992u64)),
            ("processId", json!(u64::MAX)),
            ("className", json!("")),
            ("className", json!("a\0")),
            ("text", json!(" \n")),
            ("text", json!("a\0b")),
            ("text", json!("🐱".repeat(76))),
            ("extra", json!(1)),
            ("op", json!("invoke")),
        ] {
            let mut bad = sample.clone();
            bad[key] = value;
            assert!(parse(&bad).is_none());
        }
    }

    #[test]
    fn focused_text_preserves_whitespace_and_returns_only_a_boolean() {
        let mut sample = json!({"id":1, "op":"focusedText", "hwnd":17, "processId":32,
            "className":"Editor", "text":"  私密 🐱 \n"});
        let mut output = Vec::new();
        serve(format!("{sample}\n").as_bytes(), &mut output, |request| {
            assert!(matches!(request, Request::FocusedText(_, "  私密 🐱 \n")));
            Ok(Value::Bool(true))
        })
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&output).unwrap(),
            json!({"id":1,"ok":true,"data":true})
        );
        sample["text"] = json!("x".repeat(4000));
        assert!(matches!(parse(&sample), Some(Request::FocusedText(_, _))));
        for bad in ["", "a\0b", &"🐱".repeat(2001)] {
            sample["text"] = json!(bad);
            assert!(parse(&sample).is_none());
        }
    }
}
