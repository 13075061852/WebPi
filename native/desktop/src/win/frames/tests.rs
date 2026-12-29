use super::*;

fn request(op: &str) -> Value {
    json!({"id":1,"op":op,"hwnd":123,"processId":440,"className":"测试",
        "window":{"x":-30,"y":-20,"width":100,"height":40},
        "rect":{"x":-1,"y":-1,"width":2,"height":1}})
}

#[test]
fn bounded_geometry_and_exact_fields() {
    let capture = request("capture");
    assert!(parse(&capture).is_some());
    let mut bad = capture.clone();
    for (key, value) in [
        ("x", json!(-31)),
        ("y", json!(20)),
        ("width", json!(0)),
        ("height", json!(2.5)),
        ("width", json!(i32::MAX)),
        ("extra", json!(true)),
    ] {
        bad["rect"] = capture["rect"].clone();
        bad["rect"][key] = value;
        assert!(parse(&bad).is_none());
    }
    for (key, value) in [
        ("className", json!("")),
        ("className", json!("test\u{0}")),
        ("hwnd", json!(0)),
        ("processId", json!(1u64 << 33)),
        ("points", json!([])),
        ("op", json!("write")),
        ("window", json!(null)),
    ] {
        let mut req = capture.clone();
        req[key] = value;
        assert!(parse(&req).is_none());
    }
    let mut large = capture;
    large["rect"] = json!({"x":0,"y":0,"width":4096,"height":4096});
    large["window"] = large["rect"].clone();
    assert!(parse(&large).is_some());
    large["window"]["width"] = json!(4097);
    large["rect"]["width"] = json!(4097);
    assert!(parse(&large).is_none());
    let mut sample = request("sample");
    sample["rect"]["width"] = json!(37);
    assert!(parse(&sample).is_none());
}

#[test]
fn window_print_requires_whole_target_and_no_incoming_bytes() {
    let mut print = request("captureWindow");
    assert!(parse(&print).is_none());
    print["window"] = print["rect"].clone();
    assert!(matches!(parse(&print).unwrap().mode, Mode::CaptureWindow));
    let mut extra = print.clone();
    extra["output"] = json!("forbidden");
    assert!(parse(&extra).is_none());
    let input = format!("{print}\n{}\n", request("capture"));
    let mut output = Vec::new();
    let mut calls = 0;
    run(input.as_bytes(), &mut output, |frame, pixels| {
        calls += 1;
        assert_eq!(pixels.len(), 6);
        if calls == 1 {
            assert!(matches!(frame.mode, Mode::CaptureWindow));
            pixels.copy_from_slice(&[1, 2, 3, 4, 5, 6]);
            return Err(UNAVAILABLE);
        }
        assert!(matches!(frame.mode, Mode::Capture));
        assert_eq!(pixels, &[0; 6]);
        Ok(())
    })
    .unwrap();
    assert_eq!(calls, 2);
    let mut result = output.as_slice();
    let mut line = String::new();
    result.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"id":1,"ok":false,"error":"capture_unavailable"})
    );
    line.clear();
    result.read_line(&mut line).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap(),
        json!({"id":1,"ok":true,"bytes":6})
    );
    assert_eq!(result, &[0; 6]);
}

#[test]
fn ink_verification_masks_only_the_clipped_points() {
    let mut ink = request("checkInk");
    for points in [
        json!([[1, -1]]),
        json!([[-1, -1, 0]]),
        json!([[-1, 0]]),
        json!([[2.5, 0]]),
        json!(vec![[0, -1]; MAX_POINTS + 1]),
    ] {
        ink["points"] = points;
        assert!(parse(&ink).is_none());
    }
    ink["rect"] = ink["window"].clone();
    ink["points"] = json!([[-30, -20], [69, 19]]);
    let frame = parse(&ink).unwrap();
    let Mode::Ink(points) = frame.mode else {
        panic!()
    };
    let before = vec![0; 100 * 40 * 3];
    let mut after = before.clone();
    after[(8 * 100 + 8) * 3 + 2] = 10;
    after[100 * 40 * 3 - 1] = 100;
    assert!(!check_ink(frame.rect, &[], &before, &mut after));
    assert!(check_ink(frame.rect, &points, &before, &mut after));
    after[(8 * 100 + 9) * 3] = 1;
    assert!(!check_ink(frame.rect, &points, &before, &mut after));
}

#[test]
fn pipe_handles_newlines_in_images_and_never_outputs_rejected_pixels() {
    let mut input = Vec::new();
    let rgb = [10, 13, 0, 255, 10, 42];
    for (i, op) in ["sample", "checkInk", "capture", "capture"]
        .iter()
        .enumerate()
    {
        let mut req = request(op);
        req["id"] = json!(i + 1);
        if *op == "checkInk" {
            req["points"] = json!([]);
        }
        writeln!(input, "{req}").unwrap();
        if *op != "capture" {
            input.extend(rgb);
        }
    }
    let mut output = Vec::new();
    let mut n = 0;
    run(input.as_slice(), &mut output, |_, dst| {
        assert!(dst.iter().all(|&v| v == 0));
        dst.copy_from_slice(&rgb);
        n += 1;
        if n == 3 {
            Err(BLOCKED)
        } else {
            Ok(())
        }
    })
    .unwrap();
    let mut replies = output.as_slice();
    for i in 1..=4 {
        let mut line = String::new();
        replies.read_line(&mut line).unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["id"], i);
        match i {
            1 => {
                assert_eq!(value["changed"], false);
                assert_eq!(value["ratio"].as_f64(), Some(0.0));
            }
            2 => assert_eq!(value, json!({"id":2,"ok":true,"match":true})),
            3 => assert_eq!(
                value,
                json!({"id":3,"ok":false,"error":"observation_blocked"})
            ),
            _ => assert_eq!(value, json!({"id":4,"ok":true,"bytes":6})),
        }
        if i == 1 || i == 4 {
            assert_eq!(value["bytes"], 6);
            assert_eq!(replies[..6], rgb);
            replies = &replies[6..];
        }
    }
    assert!(replies.is_empty());
}

#[test]
fn partial_or_bad_request_never_triggers_a_capture() {
    let stale = format!("{}\n", request("capture"));
    for mut input in [b"invalid\n".to_vec(), vec![0; MAX_HEADER as usize + 1]] {
        input.extend(stale.as_bytes());
        let mut out = Vec::new();
        run(input.as_slice(), &mut out, |_, _| panic!()).unwrap();
        if !out.is_empty() {
            assert_eq!(
                serde_json::from_slice::<Value>(&out).unwrap()["error"],
                "invalid_request"
            );
        }
    }
    let partial = format!("{}\n123", request("sample"));
    let mut out = Vec::new();
    assert!(run(partial.as_bytes(), &mut out, |_, _| panic!()).is_err());
    assert!(out.is_empty());
}
