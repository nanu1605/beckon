//! Whether what lies behind the tint of the main window is the glass of Windows (spec 13.3). No machine for tests can show real glass, so
//! the app looks at a few points of its own title bar and judges by itself. This is the sum, and `src-tauri` takes the points.

/// What the page lays over the glass (`--glass` in its style): a colour, and how much of what is behind it that covers.
const TINT: [f64; 3] = [12.0, 31.0, 26.0];
const COVERS: f64 = 0.85;
/// The dark glass of Windows never gets as light as this on average, and two neighbours never differ by so much.
const WHITE: f64 = 170.0;
const SHARP: f64 = 40.0;

/// What lies behind the tint, as one sees it on the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Behind {
    Glass,
    /// It is as light as a white window, or as sharp as a picture. With its lightness, for the log.
    Something(u8),
    /// Another window covers it at the moment, so nobody can know.
    Covered,
}

/// The points lie next to each other, as Windows counts colours: red in the lowest byte.
pub fn judge(colours: &[u32]) -> Behind {
    if colours.is_empty() {
        return Behind::Covered;
    }
    // The darkest of the three colours of a point, without the tint.
    let behind: Vec<f64> = colours
        .iter()
        .map(|colour| {
            let part = |at: usize| (f64::from(colour >> (8 * at) & 255) - COVERS * TINT[at]) / (1.0 - COVERS);
            (0..3).map(part).fold(255.0, f64::min)
        })
        .collect();
    #[expect(clippy::cast_precision_loss, reason = "a few dozen")]
    let light = behind.iter().sum::<f64>() / behind.len() as f64;
    let is_sharp = behind.windows(2).any(|pair| (pair[0] - pair[1]).abs() > SHARP);
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "it is cut to what a byte can hold")]
    if light > WHITE || is_sharp { Behind::Something(light.clamp(0.0, 255.0) as u8) } else { Behind::Glass }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How a point looks when this lies behind the tint.
    fn over(behind: [f64; 3]) -> u32 {
        (0..3).fold(0, |colour, at| {
            #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a colour")]
            let part = (COVERS * TINT[at] + (1.0 - COVERS) * behind[at]).round() as u32;
            colour | part << (8 * at)
        })
    }

    #[test]
    fn white_behind_the_tint_is_no_glass_and_a_dark_blur_is() {
        let many = |behind: [f64; 3]| vec![over(behind); 64];
        assert!(matches!(judge(&many([255.0; 3])), Behind::Something(250..)));
        assert!(matches!(judge(&many([249.0; 3])), Behind::Something(_)), "the light glass of Windows");
        for dark in [[44.0, 44.0, 44.0], [70.0, 50.0, 40.0], [20.0, 60.0, 110.0], [0.0; 3]] {
            assert_eq!(judge(&many(dark)), Behind::Glass, "{dark:?}");
        }
        // Letters of a window behind it, which nothing has blurred.
        let mut sharp = many([30.0; 3]);
        sharp[20] = over([200.0; 3]);
        assert!(matches!(judge(&sharp), Behind::Something(_)));
        assert_eq!(judge(&[]), Behind::Covered);
    }

    #[test]
    fn the_style_of_the_pages_has_the_same_tint() {
        let styles = ["../src/style.css", "../src/main.css"];
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let all: String = styles.iter().filter_map(|file| std::fs::read_to_string(folder.join(file)).ok()).collect();
        let [red, green, blue] = TINT;
        assert!(all.contains(&format!("--glass: rgba({red}, {green}, {blue}, {COVERS})")));
    }
}
