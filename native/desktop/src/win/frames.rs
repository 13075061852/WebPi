//! Private frame pipe. JSON lines describe exact RGB lengths.
//! A malformed header ends the stream: an untrusted payload must never be
//! reinterpreted as another command. No frame, title or handle goes to disk.
use super::Target;
use crate::positive;
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};

mod gdi;
#[cfg(test)]
mod tests;

const MAX_HEADER: u64 = 512 * 1024;
const MAX_PIXELS: usize = 16_777_216;
const MAX_POINTS: usize = 16_384;
const UNAVAILABLE: &str = "capture_unavailable";
const BLOCKED: &str = "observation_blocked";

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

fn int(n: &Value) -> Option<i32> {
    n.as_i64()?.try_into().ok()
}

impl Rect {
    fn read(value: &Value) -> Option<Self> {
        if value.as_object()?.len() != 4 {
            return None;
        }
        let rect = Self {
            x: int(&value["x"])?,
            y: int(&value["y"])?,
            width: int(&value["width"])?,
            height: int(&value["height"])?,
        };
        if rect.width < 1 || rect.height < 1 {
            return None;
        }
        rect.x.checked_add(rect.width)?;
        rect.y.checked_add(rect.height)?;
        Some(rect)
    }

    fn contains(self, inner: Self) -> bool {
        inner.x >= self.x
            && inner.y >= self.y
            && inner.x + inner.width <= self.x + self.width
            && inner.y + inner.height <= self.y + self.height
    }
}

enum Mode {
    Capture,
    CaptureWindow,
    Sample,
    Ink(Vec<(usize, usize)>),
}

struct Frame<'a> {
    target: Target<'a>,
    window: Rect,
    rect: Rect,
    mode: Mode,
}

fn parse(input: &Value) -> Option<Frame<'_>> {
    let fields = input.as_object()?.len();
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
    let window = Rect::read(&input["window"])?;
    let rect = Rect::read(&input["rect"])?;
    if !window.contains(rect)
        || rect.width > 32768
        || rect.height > 32768
        || rect.width as usize * rect.height as usize > MAX_PIXELS
    {
        return None;
    }
    let mode = match (input["op"].as_str()?, fields) {
        ("capture", 7) => Mode::Capture,
        // The destination surface must fit the entire background window.
        // The host crops only after receiving a verified complete image.
        ("captureWindow", 7) if window == rect => Mode::CaptureWindow,
        ("sample", 7) if rect.width <= 36 && rect.height <= 24 => Mode::Sample,
        ("checkInk", 8) => {
            let points = input["points"].as_array()?;
            if points.len() > MAX_POINTS {
                return None;
            }
            let mut offsets = Vec::with_capacity(points.len());
            for p in points {
                let [x, y] = p.as_array()?.as_slice() else {
                    return None;
                };
                let px = int(x)?.checked_sub(rect.x)?;
                let py = int(y)?.checked_sub(rect.y)?;
                if !(0..rect.width).contains(&px) || !(0..rect.height).contains(&py) {
                    return None;
                }
                offsets.push((px as usize, py as usize));
            }
            Mode::Ink(offsets)
        }
        _ => return None,
    };
    Some(Frame {
        target,
        window,
        rect,
        mode,
    })
}

// Match desktop-control.mjs maskInk exactly. Only previously drawn points
// exempt the clipped 17x17 squares, never the bounding box of the stroke.
fn check_ink(rect: Rect, points: &[(usize, usize)], before: &[u8], after: &mut [u8]) -> bool {
    let width = rect.width as usize;
    for &(px, py) in points {
        for row in py.saturating_sub(8)..(py + 9).min(rect.height as usize) {
            let start = (row * width + px.saturating_sub(8)) * 3;
            let end = (row * width + (px + 9).min(width)) * 3;
            after[start..end].copy_from_slice(&before[start..end]);
        }
    }
    before == after
}

pub fn serve(input: impl BufRead, output: impl Write) -> io::Result<()> {
    gdi::set_dpi();
    run(input, output, gdi::capture)
}

fn run(
    mut input: impl BufRead,
    mut output: impl Write,
    mut capture: impl FnMut(&Frame, &mut [u8]) -> Result<(), &'static str>,
) -> io::Result<()> {
    let mut line = Vec::new();
    let mut before = Vec::new();
    let mut pixels = Vec::new();
    loop {
        line.clear();
        let size = input
            .by_ref()
            .take(MAX_HEADER + 1)
            .read_until(b'\n', &mut line)?;
        if size == 0 || size > MAX_HEADER as usize || !line.ends_with(b"\n") {
            return Ok(());
        }
        let v: Value = serde_json::from_slice(&line).unwrap_or(Value::Null);
        let id = positive(&v["id"]).unwrap_or(0);
        let Some(frame) = parse(&v).filter(|_| id != 0) else {
            writeln!(
                output,
                "{}",
                json!({"id":id,"ok":false,"error":"invalid_request"})
            )?;
            return output.flush();
        };
        let bytes = frame.rect.width as usize * frame.rect.height as usize * 3;
        if matches!(frame.mode, Mode::Sample | Mode::Ink(_)) {
            before.resize(bytes, 0);
            input.read_exact(&mut before)?;
        }
        pixels.resize(bytes, 0);
        let (reply, send_rgb) = match capture(&frame, &mut pixels) {
            Err(error) => (json!({"id":id,"ok":false,"error":error}), false),
            Ok(()) => match frame.mode {
                Mode::Capture | Mode::CaptureWindow => {
                    (json!({"id":id,"ok":true,"bytes":bytes}), true)
                }
                Mode::Sample => {
                    let (changed, ratio) = crate::pixels::compare(&before, &pixels);
                    (
                        json!({"id":id,"ok":true,"bytes":bytes,"changed":changed,"ratio":ratio}),
                        true,
                    )
                }
                Mode::Ink(points) => {
                    let matched = check_ink(frame.rect, &points, &before, &mut pixels);
                    (json!({"id":id,"ok":true,"match":matched}), false)
                }
            },
        };
        writeln!(output, "{reply}")?;
        if send_rgb {
            output.write_all(&pixels)?;
        }
        output.flush()?;
        // Keep the allocation between calls, not the old image.
        pixels.fill(0);
        before.fill(0);
        before.clear();
    }
}
