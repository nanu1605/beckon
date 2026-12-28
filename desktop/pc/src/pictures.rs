//! What becomes of a picture of the screen, and how the glow around the screen looks (actions 12 and 27). Needs no Windows.

use beckon_core::place::Rect;
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer, images::Image};

/// Blue, green, red and an unused byte for each point, from the top down and without gaps.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub points: Vec<u8>,
}

/// From here on, a picture needs more points, or its smallest letters are lost.
const WIDE: u32 = 2560;

impl Picture {
    pub fn empty(width: u32, height: u32) -> Self {
        Self { width, height, points: vec![0; width as usize * height as usize * 4] }
    }

    /// Lays another picture into this one, with its corner at a place that can be outside. What sticks out is cut off.
    pub fn lay(&mut self, other: &Self, left: i32, top: i32) {
        let (to_x, from_x, width) = shared(left, self.width, other.width);
        let (to_y, from_y, height) = shared(top, self.height, other.height);
        if width == 0 {
            return;
        }
        let (own, others) = (self.width as usize * 4, other.width as usize * 4);
        for line in 0..height {
            let (to, from) = ((to_y + line) * own + to_x * 4, (from_y + line) * others + from_x * 4);
            self.points[to..to + width * 4].copy_from_slice(&other.points[from..from + width * 4]);
        }
    }

    /// Protected films and windows come out black. Then there is nothing to look at.
    pub fn is_black(&self) -> bool {
        self.points.as_chunks::<4>().0.iter().all(|point| point[..3] == [0; 3])
    }

    /// Not longer than allowed on any side. `sides` are the lengths for an ordinary picture and for a wide one. With this filter,
    /// a text reader found most of the small words again.
    pub fn for_the_model(self, sides: (u32, u32)) -> Self {
        let (width, height) = fitting((self.width, self.height), sides);
        if (width, height) == (self.width, self.height) {
            return self;
        }
        let large =
            Image::from_vec_u8(self.width, self.height, self.points, PixelType::U8x4).expect("it has this size");
        let mut small = Image::new(width, height, PixelType::U8x4);
        let how = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3)).use_alpha(false);
        Resizer::new().resize(&large, &mut small, &how).expect("both have the same kind of points");
        Self { width, height, points: small.into_vec() }
    }

    /// Three bytes for each point, as Windows' own packer wants them.
    pub fn bgr(&self) -> Vec<u8> {
        self.points.as_chunks::<4>().0.iter().flat_map(|&[blue, green, red, _]| [blue, green, red]).collect()
    }

    /// For the file that the user keeps: exact, and quick.
    pub fn png(&self) -> Result<Vec<u8>, png::EncodingError> {
        let colours: Vec<u8> =
            self.points.as_chunks::<4>().0.iter().flat_map(|&[blue, green, red, _]| [red, green, blue]).collect();
        let mut file = Vec::with_capacity(colours.len() / 8);
        let mut encoder = png::Encoder::new(&mut file, self.width, self.height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        let mut writer = encoder.write_header()?;
        writer.write_image_data(&colours)?;
        writer.finish()?;
        Ok(file)
    }
}

/// The size of a picture whose longest side is not longer than allowed. It keeps its shape, and never grows.
fn fitting((width, height): (u32, u32), (ordinary, wide): (u32, u32)) -> (u32, u32) {
    let side = width.max(height);
    let longest = if side > WIDE { wide } else { ordinary };
    if side <= longest {
        return (width, height);
    }
    let fit = |length: u32| {
        let fits = u64::from(length) * u64::from(longest) / u64::from(side);
        u32::try_from(fits).unwrap_or(longest).max(1)
    };
    (fit(width), fit(height))
}

/// The smallest area that holds both.
pub fn around(a: Rect, b: Rect) -> Rect {
    Rect {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    }
}

/// The area that belongs to both, if there is any.
pub fn common(a: Rect, b: Rect) -> Option<Rect> {
    let both = Rect {
        left: a.left.max(b.left),
        top: a.top.max(b.top),
        right: a.right.min(b.right),
        bottom: a.bottom.min(b.bottom),
    };
    (both.left < both.right && both.top < both.bottom).then_some(both)
}

/// What two lines have in common if the second one begins `at` points after the first: where that begins in each, and its length.
fn shared(at: i32, own: u32, others: u32) -> (usize, usize, usize) {
    let (at, own, others) = (i64::from(at), i64::from(own), i64::from(others));
    let (from, to) = (at.max(0), (at + others).min(own));
    let count = |points: i64| usize::try_from(points).unwrap_or(0);
    (count(from), count(from - at), count(to - from))
}

/// A bright (HDR) screen gives numbers with a half-precision point, where 1 is a light of 80 nits. This is the normal byte for
/// each of the 65,536 possible numbers. `white` is how bright a white window is on that screen, in the same measure (Settings >
/// Display > HDR > SDR content brightness). Without it, everything looks washed out.
pub fn table_for_bright(white: f32) -> Vec<u8> {
    (0..=u16::MAX)
        .map(|half| {
            let light = (from_half(half) / white.max(1.0)).clamp(0.0, 1.0);
            let value = if light <= 0.003_130_8 { light * 12.92 } else { 1.055 * light.powf(1.0 / 2.4) - 0.055 };
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "between 0 and 255.5, or no number"
            )]
            let byte = (value * 255.0 + 0.5) as u8;
            byte
        })
        .collect()
}

/// Turns the points of a bright screen, which come as red, green, blue and how thick, into those of a `Picture`.
pub fn from_bright(points: &[u16], table: &[u8]) -> impl Iterator<Item = u8> {
    let normal = |half: u16| table[usize::from(half)];
    points
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(move |&[red, green, blue, _]| [normal(blue), normal(green), normal(red), 0])
}

fn from_half(half: u16) -> f32 {
    let (exponent, fraction) = (half >> 10 & 31, f32::from(half & 1023));
    let size = match exponent {
        0 => fraction * 2_f32.powi(-24),
        31 => f32::INFINITY,
        _ => (1.0 + fraction / 1024.0) * 2_f32.powi(i32::from(exponent) - 15),
    };
    if half >> 15 == 1 { -size } else { size }
}

/// What a model has to know about a picture and cannot see in it. `screen` is its number, counted from the left, and how many
/// there are. `pointer` is where the mouse is on the desktop.
pub fn about(area: Rect, window: bool, screen: (usize, usize), pointer: Option<(i32, i32)>) -> String {
    let what = match (window, screen) {
        (false, (_, 1)) => "This is the only screen".to_owned(),
        (false, (number, all)) => format!("This is screen {number} of {all}, counted from the left"),
        (true, (_, 1)) => "This is the window in use".to_owned(),
        (true, (number, all)) => format!("This is the window in use, on screen {number} of {all} from the left"),
    };
    let pointer = pointer.filter(|(x, y)| area.contains(*x, *y)).map_or_else(
        || "the mouse pointer is not on it".to_owned(),
        |(x, y)| {
            let percent = |from: i32, length: i32| i64::from(from) * 100 / i64::from(length.max(1));
            let (across, down) = (percent(x - area.left, area.width()), percent(y - area.top, area.height()));
            format!("the mouse pointer, which is not drawn, is {across} percent from the left and {down} from the top")
        },
    );
    format!("{what}, and {pointer}. Black areas can be protected films.")
}

/// Four narrow strips along the edges of a screen, counted from its corner. None of them covers the screen, so Windows does not
/// take them for a film or a game, and the graphics card has little to mix.
pub fn strips(width: i32, height: i32, deep: i32) -> [Rect; 4] {
    let (inner_right, inner_bottom) = (width - deep, height - deep);
    [
        Rect { left: 0, top: 0, right: width, bottom: deep },
        Rect { left: 0, top: inner_bottom, right: width, bottom: height },
        Rect { left: 0, top: deep, right: deep, bottom: inner_bottom },
        Rect { left: inner_right, top: deep, right: width, bottom: inner_bottom },
    ]
}

/// The points of one strip as a layered window wants them: how thick, red, green and blue, with the colours already thinned.
/// `line` and `soft` are in points of the screen. The line is solid, and what is soft fades towards the middle.
pub fn paint((width, height): (i32, i32), strip: Rect, line: i32, soft: i32, [red, green, blue]: [u8; 3]) -> Vec<u32> {
    let thinned = |distance: i32| {
        let left_over = 1.0 - f64::from((distance - line).max(0)) / f64::from(soft.max(1));
        let thick = if distance < line { 1.0 } else { 0.5 * left_over.max(0.0).powi(2) };
        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "between 0 and 255")]
        let byte = |colour: u8| (f64::from(colour) * thick).round() as u32;
        byte(255) << 24 | byte(red) << 16 | byte(green) << 8 | byte(blue)
    };
    let shades: Vec<u32> = (0..line + soft).map(thinned).collect();
    let mut points = Vec::with_capacity(usize::try_from(strip.width() * strip.height()).unwrap_or(0));
    for y in strip.top..strip.bottom {
        let down = y.min(height - 1 - y);
        points.extend((strip.left..strip.right).map(|x| {
            let distance = down.min(x).min(width - 1 - x);
            usize::try_from(distance).ok().and_then(|distance| shades.get(distance)).copied().unwrap_or(0)
        }));
    }
    points
}

#[cfg(test)]
mod tests {
    use super::*;

    const JADE: [u8; 3] = [0x2F, 0xE0, 0xA0];

    #[test]
    fn a_white_window_on_a_bright_screen_is_white_again() {
        // 0x3C00 is 1, 0x4100 is 2.5: white at 200 nits.
        let table = table_for_bright(2.5);
        assert_eq!((table[0], table[0x4100], table[0x7C00], table[0xC100]), (0, 255, 255, 0));
        assert_eq!(table[0x3C00], 170);
        assert_eq!(table_for_bright(1.0)[0x3C00], 255);
        let points: Vec<u8> = from_bright(&[0x4100, 0x3C00, 0, 0x3C00, 0, 0, 0x4100, 0], &table).collect();
        assert_eq!(points, [0, 170, 255, 0, 255, 0, 0, 0], "red comes last in a picture");
    }

    #[test]
    fn it_gets_smaller_and_keeps_its_shape() {
        let size = |width, height| fitting((width, height), (1568, 2560));
        assert_eq!(size(1920, 1080), (1568, 882));
        assert_eq!(size(1080, 1920), (882, 1568));
        assert_eq!(size(2560, 1440), (1568, 882));
        assert_eq!(size(3840, 2160), (2560, 1440), "small letters on a large screen");
        assert_eq!(size(1366, 768), (1366, 768));
        assert_eq!(size(2000, 1), (1568, 1));

        let grey = Picture { width: 40, height: 20, points: vec![99; 40 * 20 * 4] };
        let small = Picture { width: 10, height: 5, points: vec![99; 10 * 5 * 4] };
        assert_eq!(grey.clone().for_the_model((10, 2560)), small);
        assert_eq!(grey.clone().for_the_model((40, 2560)), grey);
    }

    #[test]
    fn screens_beside_and_above_each_other_fit_together() {
        let mut desk = Picture::empty(4, 3);
        let one = Picture { width: 2, height: 2, points: vec![9; 16] };
        desk.lay(&one, 2, 1);
        desk.lay(&one, -1, -1);
        for outside in [(4, 0), (0, 3), (-2, 0), (0, -2), (9, 9), (i32::MIN, i32::MAX)] {
            desk.lay(&one, outside.0, outside.1);
        }
        let seen: Vec<u8> = desk.points.as_chunks::<4>().0.iter().map(|point| point[0]).collect();
        assert_eq!(seen, [9, 0, 0, 0, 0, 0, 9, 9, 0, 0, 9, 9]);
        assert!(!desk.is_black() && Picture::empty(2, 2).is_black());

        // A window that is cut out of a screen.
        let screen = Picture { width: 3, height: 1, points: vec![1, 1, 1, 0, 2, 2, 2, 0, 3, 3, 3, 0] };
        let mut window = Picture::empty(1, 1);
        window.lay(&screen, -1, 0);
        assert_eq!(window.points, [2, 2, 2, 0]);
    }

    #[test]
    fn an_area_can_lie_on_two_screens() {
        let rect = |left, top, right, bottom| Rect { left, top, right, bottom };
        let (left, right) = (rect(-1920, 0, 0, 1080), rect(0, 0, 2560, 1440));
        assert_eq!(around(left, right), rect(-1920, 0, 2560, 1440));
        assert_eq!(common(rect(-100, 900, 300, 1300), left), Some(rect(-100, 900, 0, 1080)));
        assert_eq!(common(left, right), None, "they only touch");
    }

    #[test]
    fn the_file_holds_exactly_what_was_there() {
        let picture = Picture { width: 2, height: 1, points: vec![1, 2, 3, 0, 4, 5, 6, 255] };
        assert_eq!(picture.bgr(), [1, 2, 3, 4, 5, 6]);
        let file = picture.png().unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(file)).read_info().unwrap();
        let mut colours = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut colours).unwrap();
        assert_eq!((info.width, info.height, info.color_type), (2, 1, png::ColorType::Rgb));
        assert_eq!(colours, [3, 2, 1, 6, 5, 4]);
    }

    #[test]
    fn the_model_hears_what_it_cannot_see() {
        let screen = Rect { left: -1920, top: 0, right: 0, bottom: 1080 };
        assert_eq!(
            about(screen, false, (1, 2), Some((-960, 270))),
            "This is screen 1 of 2, counted from the left, and the mouse pointer, which is not drawn, is 50 percent from the left \
             and 25 from the top. Black areas can be protected films."
        );
        assert_eq!(
            about(screen, true, (1, 1), Some((10, 10))),
            "This is the window in use, and the mouse pointer is not on it. Black areas can be protected films."
        );
        assert!(
            about(screen, false, (1, 1), None).starts_with("This is the only screen, and the mouse pointer is not")
        );
        assert!(
            about(screen, true, (2, 3), None).starts_with("This is the window in use, on screen 2 of 3 from the left")
        );
    }

    #[test]
    fn the_strips_lie_around_the_screen_without_a_gap() {
        let strips = strips(1920, 1080, 31);
        assert_eq!(strips.iter().map(|s| s.width() * s.height()).sum::<i32>(), 1920 * 1080 - (1920 - 62) * (1080 - 62));
        let top = paint((1920, 1080), strips[0], 3, 28, JADE);
        assert_eq!(top.len(), 1920 * 31);
        // Solid at the edge, half as thick beside the line, and nothing left at the inner end.
        assert_eq!((top[0], top[2 * 1920 + 900], top[3 * 1920 + 900] >> 24), (0xFF2F_E0A0, 0xFF2F_E0A0, 128));
        assert!(top[30 * 1920 + 900] >> 24 <= 1);
        // At the corners it goes round, so that the side strips meet the upper one without a step.
        let left = paint((1920, 1080), strips[2], 3, 28, JADE);
        assert_eq!(left[..31], top[30 * 1920..30 * 1920 + 31]);
    }

    #[test]
    fn no_colour_of_the_glow_is_stronger_than_it_is_thick() {
        for point in paint((300, 200), strips(300, 200, 31)[1], 3, 28, [255, 180, 138]) {
            let [thick, colours @ ..] = point.to_be_bytes();
            assert!(colours.iter().all(|colour| *colour <= thick), "{point:08x}");
        }
    }
}
