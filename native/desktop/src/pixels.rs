//! Keep click validation in sync with desktop-observation.mjs. Inputs are
//! packed RGB patches clipped to the same rectangle, at most 36 x 24.
fn shift(before: &[u8], after: &[u8], channel: usize) -> i16 {
    let mut counts = [0_u16; 511];
    for i in (channel..before.len()).step_by(3) {
        counts[255 + after[i] as usize - before[i] as usize] += 1;
    }
    let mut remaining = (before.len().div_ceil(6)) as i32;
    for (i, count) in counts.into_iter().enumerate() {
        remaining -= i32::from(count);
        if remaining <= 0 {
            let delta = i as i16 - 255;
            return if delta.abs() <= 26 { delta } else { 0 };
        }
    }
    0
}

// Only accept a switch between subpixel and grayscale text when the solid
// strokes, background and edge coverage still describe the same glyph.
fn same_edges(lcd: &[u8], gray: &[u8], ink: u8) -> bool {
    let bg = &lcd[..3];
    let range = [0, 1, 2].map(|i| f64::from(ink) - f64::from(bg[i]));
    if range.iter().any(|v| v.abs() < 64.0) {
        return false;
    }
    let coverage =
        |pixel: &[u8]| [0, 1, 2].map(|i| (f64::from(pixel[i]) - f64::from(bg[i])) / range[i]);
    let (mut field, mut solid, mut edges, mut rising, mut falling) = (0, 0, 0, 0, 0);
    let mut squared_error = 0.0;
    for (a, b) in lcd.as_chunks::<3>().0.iter().zip(gray.as_chunks::<3>().0) {
        if a == b {
            if a == bg {
                field += 1;
            } else if *a == [ink; 3] {
                solid += 1;
            } else {
                return false;
            }
            continue;
        }
        let [x, y, z] = coverage(b);
        let [r, g, b] = coverage(a);
        let alpha = (x + y + z) / 3.0;
        if r.min(g).min(b) < 0.0
            || r.max(g).max(b) > 1.0
            || r + g + b == 0.0
            || r + g + b == 3.0
            || alpha <= 0.0
            || alpha >= 1.0
            || x.max(y).max(z) - x.min(y).min(z) > 0.016
        {
            return false;
        }
        let predicted = ((r.powf(2.2) + g.powf(2.2) + b.powf(2.2)) / 3.0).powf(1.0 / 2.2);
        let error = predicted - alpha;
        if error.abs() > 0.08 {
            return false;
        }
        squared_error += error * error;
        rising += i32::from(r - b > 0.25);
        falling += i32::from(b - r > 0.25);
        edges += 1;
    }
    field * 6 > lcd.len()
        && solid >= 4
        && rising >= 4
        && falling >= 4
        && squared_error <= f64::from(edges) * 0.012_f64.powi(2)
}

pub fn compare(before: &[u8], after: &[u8]) -> (bool, f64) {
    if before.is_empty()
        || before.len() != after.len()
        || before.len() > 36 * 24 * 3
        || !before.len().is_multiple_of(3)
    {
        return (true, 1.0);
    }
    if before == after {
        return (false, 0.0);
    }
    let offsets = [0, 1, 2].map(|i| shift(before, after, i));
    let (mut different, mut strong, mut peak) = (0, 0, 0);
    for (old, new) in before
        .as_chunks::<3>()
        .0
        .iter()
        .zip(after.as_chunks::<3>().0)
    {
        let mut difference = 0;
        for i in 0..3 {
            let delta = i16::from(new[i]) - i16::from(old[i]);
            difference = difference
                .max(delta - offsets[i].max(0))
                .max(offsets[i].min(0) - delta);
        }
        different += i32::from(difference > 6);
        strong += i32::from(difference >= 18);
        peak = peak.max(difference);
    }
    if different >= 16
        && offsets == [0; 3]
        && [255, 0]
            .into_iter()
            .any(|ink| same_edges(before, after, ink) || same_edges(after, before, ink))
    {
        return (false, 0.0);
    }
    let ratio = f64::from(different) / (before.len() / 3) as f64;
    (peak >= 48 || strong >= 2 || ratio >= 0.005, ratio)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipped_targets_and_click_thresholds() {
        let original = vec![128; 36 * 24 * 3];
        assert_eq!(compare(&original, &original), (false, 0.0));
        assert_eq!(compare(&original, &[]), (true, 1.0));
        assert_eq!(compare(&original, &[154; 36 * 24 * 3]), (false, 0.0));
        assert_eq!(compare(&original, &[155; 36 * 24 * 3]), (true, 1.0));
        for (delta, n, changed) in [
            (6, 6, false),
            (7, 4, false),
            (7, 5, true),
            (18, 1, false),
            (18, 2, true),
            (47, 1, false),
            (48, 1, true),
        ] {
            let mut live = original.clone();
            for i in 0..n {
                live[3 * i + 1] += delta;
            }
            assert_eq!(compare(&original, &live).0, changed);
        }
        assert_eq!(compare(&[15; 3], &[0; 3]), (false, 0.0));
        assert_eq!(compare(&[35; 3], &[0; 3]), (true, 1.0));
    }

    #[test]
    fn same_glyph_but_not_a_moved_stroke() {
        let button = |lcd: bool| {
            let mut bytes = [52, 80, 178].repeat(36 * 24);
            for x in [8, 16, 26] {
                for y in 6..18 {
                    let i = (y * 36 + x) * 3;
                    bytes[i - 3..i].copy_from_slice(if lcd {
                        &[52, 188, 243]
                    } else {
                        &[176, 187, 225]
                    });
                    bytes[i..i + 3].fill(255);
                    bytes[i + 3..i + 6].copy_from_slice(if lcd {
                        &[222, 188, 178]
                    } else {
                        &[176, 187, 225]
                    });
                }
            }
            bytes
        };
        let lcd = button(true);
        let mut gray = button(false);
        assert_eq!(compare(&lcd, &gray), (false, 0.0));
        assert_eq!(compare(&gray, &lcd), (false, 0.0));
        gray.rotate_right(3);
        assert!(compare(&lcd, &gray).0);
    }
}
