//! Top-down DIB capture. GDI objects are owned by this call.
use super::{Frame, Mode, Rect, BLOCKED, UNAVAILABLE};
use crate::win::{
    geometry, GetForegroundWindow, SetProcessDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::{
    Foundation::{E_ACCESSDENIED, HANDLE, HWND, POINT, RECT},
    Graphics::Gdi::{
        BitBlt, ClientToScreen, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject,
        GdiFlush, GetDC, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT,
        DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
    },
    Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS},
    UI::{
        HiDpi::{AreDpiAwarenessContextsEqual, GetThreadDpiAwarenessContext},
        WindowsAndMessaging::{
            GetClientRect, GetSystemMetrics, GetWindowDisplayAffinity, PW_RENDERFULLCONTENT,
            SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        },
    },
};

pub(super) fn set_dpi() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

fn check(frame: &Frame) -> Result<(), &'static str> {
    let hwnd = HWND(frame.target.hwnd as _);
    let (_, _, rect, minimized) = geometry(hwnd, Some(&frame.target)).ok_or("target_changed")?;
    let r = frame.window;
    let foreground = unsafe { GetForegroundWindow() } == hwnd;
    if minimized
        || foreground == matches!(frame.mode, Mode::CaptureWindow)
        || rect.left != r.x
        || rect.top != r.y
        || rect.right != r.x + r.width
        || rect.bottom != r.y + r.height
    {
        return Err("target_changed");
    }
    let mut affinity = 0;
    // Display affinity is not available on all window types. Treat explicit
    // protection or access denial as terminal, never a capture retry.
    let status = unsafe { GetWindowDisplayAffinity(hwnd, &mut affinity) };
    if affinity != 0 || status.is_err_and(|error| error.code() == E_ACCESSDENIED) {
        return Err(BLOCKED);
    }
    Ok(())
}

struct Surface {
    screen: HDC,
    dest: HDC,
    image: HBITMAP,
    old: HGDIOBJ,
}

impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            if !self.old.is_invalid() {
                SelectObject(self.dest, self.old);
            }
            if !self.dest.is_invalid() {
                let _ = DeleteDC(self.dest);
            }
            if !self.image.is_invalid() {
                let _ = DeleteObject(self.image);
            }
            if !self.screen.is_invalid() {
                ReleaseDC(HWND::default(), self.screen);
            }
        }
    }
}

// Preserve black off-screen borders at the physical window origin. Virtual
// desktops may span several monitors to the left or above screen zero.
fn clip(wanted: Rect, screen: Rect) -> Option<Rect> {
    let x = wanted.x.max(screen.x);
    let y = wanted.y.max(screen.y);
    let right = (wanted.x + wanted.width).min(screen.x.checked_add(screen.width)?);
    let bottom = (wanted.y + wanted.height).min(screen.y.checked_add(screen.height)?);
    (right > x && bottom > y).then(|| Rect {
        x,
        y,
        width: right - x,
        height: bottom - y,
    })
}

fn rgb(bgrx: &[u8], out: &mut [u8]) {
    for (src, dst) in bgrx
        .as_chunks::<4>()
        .0
        .iter()
        .zip(out.as_chunks_mut::<3>().0)
    {
        *dst = [src[2], src[1], src[0]];
    }
}

fn client_area(hwnd: HWND) -> Result<Rect, &'static str> {
    let mut client = RECT::default();
    unsafe { GetClientRect(hwnd, &mut client) }.map_err(|_| UNAVAILABLE)?;
    let mut a = POINT {
        x: client.left,
        y: client.top,
    };
    let mut b = POINT {
        x: client.right,
        y: client.bottom,
    };
    unsafe {
        if !ClientToScreen(hwnd, &mut a).as_bool() || !ClientToScreen(hwnd, &mut b).as_bool() {
            return Err(UNAVAILABLE);
        }
    }
    // Map both corners for mirrored layouts.
    let x = a.x.min(b.x);
    let y = a.y.min(b.y);
    Ok(Rect {
        x,
        y,
        width: a.x.max(b.x).checked_sub(x).ok_or(UNAVAILABLE)?,
        height: a.y.max(b.y).checked_sub(y).ok_or(UNAVAILABLE)?,
    })
}

// Some providers acknowledge PrintWindow but paint only the title bar.
// Ignore alpha and all non-client pixels when checking for usable content.
fn painted(window: Rect, client: Rect, bgrx: &[u8]) -> bool {
    if client.width <= 0 || client.height <= 0 || !window.contains(client) {
        return false;
    }
    let stride = window.width as usize * 4;
    let x = (client.x - window.x) as usize * 4;
    let y = (client.y - window.y) as usize;
    let first = y * stride + x;
    let color = &bgrx[first..first + 3];
    bgrx.chunks_exact(stride)
        .skip(y)
        .take(client.height as usize)
        .any(|row| {
            row[x..x + client.width as usize * 4]
                .as_chunks::<4>()
                .0
                .iter()
                .any(|pixel| &pixel[..3] != color)
        })
}

fn screen_copy(surface: &Surface, rect: Rect) -> Result<(), &'static str> {
    let screen = unsafe {
        Rect {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            width: GetSystemMetrics(SM_CXVIRTUALSCREEN),
            height: GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    };
    let visible = clip(rect, screen).ok_or(BLOCKED)?;
    unsafe {
        BitBlt(
            surface.dest,
            visible.x - rect.x,
            visible.y - rect.y,
            visible.width,
            visible.height,
            surface.screen,
            visible.x,
            visible.y,
            CAPTUREBLT | SRCCOPY,
        )
    }
    .map_err(capture_error)
}

fn capture_error(error: windows::core::Error) -> &'static str {
    if error.code() == E_ACCESSDENIED {
        BLOCKED
    } else {
        UNAVAILABLE
    }
}

fn copy(frame: &Frame, out: &mut [u8]) -> Result<(), &'static str> {
    let rect = frame.rect;
    let background = matches!(frame.mode, Mode::CaptureWindow);
    let hwnd = HWND(frame.target.hwnd as _);
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: rect.width,
            biHeight: -rect.height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: the checked frame has at most 16 Mi pixels. At 32 bpp rows
    // need no padding, and the DIB stays selected and alive through the
    // conversion. Flush GDI before reading the bitmap from this thread.
    unsafe {
        let mut surface = Surface {
            // A null source creates a memory DC. Never read screen pixels for
            // a background target, even when its provider cannot paint.
            screen: if background {
                HDC::default()
            } else {
                GetDC(HWND::default())
            },
            dest: HDC::default(),
            image: HBITMAP::default(),
            old: HGDIOBJ::default(),
        };
        if !background && surface.screen.is_invalid() {
            return Err(UNAVAILABLE);
        }
        surface.dest = CreateCompatibleDC(surface.screen);
        if surface.dest.is_invalid() {
            return Err(UNAVAILABLE);
        }
        let mut bits = std::ptr::null_mut();
        surface.image = CreateDIBSection(
            surface.dest,
            &info,
            DIB_RGB_COLORS,
            &mut bits,
            HANDLE::default(),
            0,
        )
        .map_err(|_| UNAVAILABLE)?;
        if bits.is_null() {
            return Err(UNAVAILABLE);
        }
        let len = rect.width as usize * rect.height as usize * 4;
        bits.cast::<u8>().write_bytes(0, len);
        surface.old = SelectObject(surface.dest, surface.image);
        if surface.old.is_invalid() {
            return Err(UNAVAILABLE);
        }
        if background {
            // PrintWindow is synchronous and can block on a hung application.
            // The controller bounds this isolated --frames process and kills
            // it on timeout, cancellation or handoff to another session.
            check(frame)?;
            PrintWindow(hwnd, surface.dest, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT))
                .ok()
                .map_err(capture_error)?;
        } else {
            screen_copy(&surface, rect)?;
        }
        if !GdiFlush().as_bool() {
            return Err(UNAVAILABLE);
        }
        let bgrx = std::slice::from_raw_parts(bits.cast::<u8>(), len);
        if background && !painted(rect, client_area(hwnd)?, bgrx) {
            return Err(UNAVAILABLE);
        }
        rgb(bgrx, out);
    }
    Ok(())
}

pub(super) fn capture(frame: &Frame, out: &mut [u8]) -> Result<(), &'static str> {
    if !unsafe {
        AreDpiAwarenessContextsEqual(
            GetThreadDpiAwarenessContext(),
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        )
    }
    .as_bool()
    {
        return Err(UNAVAILABLE);
    }
    check(frame)?;
    let result = copy(frame, out);
    check(frame)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_bar_or_alpha_alone_do_not_prove_client_content() {
        let window = Rect {
            x: -300,
            y: -20,
            width: 6,
            height: 5,
        };
        let client = Rect {
            x: -299,
            y: -18,
            width: 4,
            height: 2,
        };
        let mut raw = [0u8; 6 * 5 * 4];
        assert!(!painted(window, client, &raw));
        raw[0..6 * 2 * 4].fill(255); // painted non-client area
        raw[(6 * 2 + 2) * 4 + 3] = 255; // unused high byte
        assert!(!painted(window, client, &raw));
        raw[(6 * 3 + 4) * 4] = 255; // last client pixel
        assert!(painted(window, client, &raw));
        assert!(!painted(window, Rect { x: -301, ..client }, &raw));
        assert!(!painted(window, Rect { width: 0, ..client }, &raw));
        raw.fill(255);
        assert!(!painted(window, client, &raw));
    }

    #[test]
    fn negative_origins_clipped_borders_and_rgb_order() {
        let monitor = Rect {
            x: -1920,
            y: -900,
            width: 3840,
            height: 1980,
        };
        let area = Rect {
            x: -1928,
            y: -908,
            width: 24,
            height: 25,
        };
        assert_eq!(
            clip(area, monitor),
            Some(Rect {
                x: -1920,
                y: -900,
                width: 16,
                height: 17
            })
        );
        assert_eq!(clip(Rect { x: 1920, ..area }, monitor), None);
        assert_eq!(
            clip(
                Rect {
                    x: i32::MIN,
                    ..area
                },
                monitor
            ),
            None
        );
        let mut packed = [0; 6];
        rgb(&[1, 2, 3, 10, 4, 5, 6, 255], &mut packed);
        assert_eq!(packed, [3, 2, 1, 6, 5, 4]);
    }
}
