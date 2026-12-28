//! The signs on the icon beside the clock (spec 15.5): a slash if the microphone is switched off, and a dot if an approval waits. They are
//! drawn in code on top of the icon, which itself stays as it is.

/// From this corner to that one, as a part of the width.
const FROM: (f32, f32) = (0.16, 0.16);
const TO: (f32, f32) = (0.84, 0.84);
/// The stroke, and the gap on both sides of it that keeps it apart from the logo. For an icon of 32 pixels.
const STROKE: f32 = 3.4;
const GAP: f32 = 2.2;
/// Amber, which also stands for "needs your attention" elsewhere (15.2).
const AMBER: [u8; 3] = [0xFF, 0xB0, 0x20];
/// On a light taskbar, the amber of the dark one could hardly be seen.
const DARK_AMBER: [u8; 3] = [0xB4, 0x5F, 0x06];

/// The middle of the dot, at the lower right, and how wide it is.
const DOT: (f32, f32) = (0.77, 0.77);
const DOT_WIDTH: f32 = 12.5;

/// Draws a slash over a square icon. `pixels` are red, green, blue and opacity, line by line.
pub fn cross_out(pixels: &mut [u8], width: usize, light_taskbar: bool) {
    draw(pixels, width, light_taskbar, FROM, TO, STROKE);
}

/// Draws a dot in the corner of it.
pub fn dot(pixels: &mut [u8], width: usize, light_taskbar: bool) {
    draw(pixels, width, light_taskbar, DOT, DOT, DOT_WIDTH);
}

/// A line with round ends. If both ends are the same, that is a dot.
fn draw(pixels: &mut [u8], width: usize, light_taskbar: bool, from: (f32, f32), to: (f32, f32), wide: f32) {
    let colour = if light_taskbar { DARK_AMBER } else { AMBER };
    #[expect(clippy::cast_precision_loss, reason = "an icon has a few pixels")]
    let size = width as f32;
    let scale = size / 32.0;
    for (index, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        #[expect(clippy::cast_precision_loss, reason = "an icon has a few pixels")]
        let (x, y) = ((index % width) as f32 + 0.5, (index / width) as f32 + 0.5);
        let away = distance((x, y), (from.0 * size, from.1 * size), (to.0 * size, to.1 * size)) / scale;
        // One pixel of blur at the edges, or the slash would look like a staircase.
        let covered = |half: f32| (half + 0.5 - away).clamp(0.0, 1.0);
        let (stroke, gap) = (covered(wide / 2.0), covered(wide / 2.0 + GAP));
        let under = f32::from(pixel[3]) / 255.0 * (1.0 - gap);
        let opacity = stroke + under * (1.0 - stroke);
        if opacity > 0.0 {
            for (part, wanted) in pixel.iter_mut().zip(colour) {
                *part = byte((f32::from(wanted) * stroke + f32::from(*part) * under * (1.0 - stroke)) / opacity);
            }
        }
        pixel[3] = byte(opacity * 255.0);
    }
}

#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "it is between 0 and 255")]
fn byte(value: f32) -> u8 {
    value.round().clamp(0.0, 255.0) as u8
}

fn distance((x, y): (f32, f32), (ax, ay): (f32, f32), (bx, by): (f32, f32)) -> f32 {
    let (dx, dy) = (bx - ax, by - ay);
    let long = (dx * dx + dy * dy).max(f32::EPSILON);
    let along = (((x - ax) * dx + (y - ay) * dy) / long).clamp(0.0, 1.0);
    (x - ax - along * dx).hypot(y - ay - along * dy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_slash_goes_across_with_a_gap_and_leaves_the_rest_of_the_icon_alone() {
        let white = [255, 255, 255, 255];
        let mut icon = white.repeat(32 * 32);
        cross_out(&mut icon, 32, false);
        let at = |x: usize, y: usize| <[u8; 4]>::try_from(&icon[(y * 32 + x) * 4..][..4]).unwrap();
        assert_eq!(at(16, 16), [0xFF, 0xB0, 0x20, 255], "amber in the middle");
        assert_eq!(at(10, 10), [0xFF, 0xB0, 0x20, 255]);
        assert_eq!(at(18, 14)[3], 0, "a gap beside it");
        assert_eq!([at(16, 4), at(4, 28), at(0, 0), at(31, 31)], [white; 4]);
        // And where the icon is empty, only the slash comes.
        let mut empty = vec![0; 32 * 32 * 4];
        cross_out(&mut empty, 32, true);
        assert_eq!(empty[(16 * 32 + 16) * 4..][..4], [0xB4, 0x5F, 0x06, 255]);
        assert_eq!(empty[(16 * 32 + 4) * 4..][..4], [0; 4]);
    }

    #[test]
    fn the_dot_stands_in_the_corner_with_a_gap_around_it() {
        let white = [255, 255, 255, 255];
        let mut icon = white.repeat(32 * 32);
        dot(&mut icon, 32, false);
        let at = |x: usize, y: usize| <[u8; 4]>::try_from(&icon[(y * 32 + x) * 4..][..4]).unwrap();
        assert_eq!([at(24, 24), at(28, 24)], [[0xFF, 0xB0, 0x20, 255]; 2]);
        assert_eq!(at(24, 17)[3], 0, "a gap around it");
        assert_eq!([at(16, 16), at(4, 28), at(28, 4), at(0, 0)], [white; 4]);
    }
}
