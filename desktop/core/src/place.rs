//! Where the windows stand on the screen (spec 13.1, 16.3). All sizes in the design are for a screen at 100%, and
//! everything here comes out in the real pixels of the screen.

use std::{fmt, str::FromStr};

/// A part of the desktop, in real pixels. `right` and `bottom` lie just outside, as Windows has it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn width(&self) -> i32 {
        self.right - self.left
    }

    pub fn height(&self) -> i32 {
        self.bottom - self.top
    }

    fn at(left: i32, top: i32, width: i32, height: i32) -> Self {
        Self { left, top, right: left + width, bottom: top + height }
    }

    pub fn contains(&self, x: i32, y: i32) -> bool {
        (self.left..self.right).contains(&x) && (self.top..self.bottom).contains(&y)
    }

    /// Whether nothing of `other` can be seen beside it.
    pub fn covers(&self, other: &Self) -> bool {
        self.left <= other.left && self.top <= other.top && self.right >= other.right && self.bottom >= other.bottom
    }

    fn touches(&self, other: &Self) -> bool {
        self.left < other.right && other.left < self.right && self.top < other.bottom && other.top < self.bottom
    }
}

/// How a place is saved, such as `100,80,1220,800`.
impl fmt::Display for Rect {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{},{},{},{}", self.left, self.top, self.right, self.bottom)
    }
}

impl FromStr for Rect {
    type Err = ();

    fn from_str(text: &str) -> Result<Self, ()> {
        let numbers: Vec<i32> = text.split(',').map(str::parse).collect::<Result<_, _>>().map_err(|_| ())?;
        let [left, top, right, bottom] = numbers[..] else { return Err(()) };
        // A place far outside of any screen would only make the sums below overflow.
        let sane = numbers.iter().all(|n| n.abs() < 100_000) && left < right && top < bottom;
        if sane { Ok(Self { left, top, right, bottom }) } else { Err(()) }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Screen {
    pub all: Rect,
    /// Without the taskbar.
    pub work: Rect,
    /// 1.0 at 100%, 1.5 at 150%.
    pub scale: f64,
    pub primary: bool,
}

impl Screen {
    pub fn pixels(&self, size: f64) -> i32 {
        #[expect(clippy::cast_possible_truncation, reason = "a screen has a few thousand pixels")]
        let pixels = (size * self.scale).round() as i32;
        pixels
    }
}

/// The circle of the floating orb, and the edge around it that the window needs for its soft shadow.
pub const ORB: f64 = 76.0;
pub const ORB_EDGE: f64 = 8.0;
const ORB_FROM_RIGHT: f64 = 28.0;
const ORB_FROM_BOTTOM: f64 = 72.0;

const BUBBLE_GAP: f64 = 12.0;

/// The small card above the orb (16.5).
pub const CARD: f64 = 400.0;
const CARD_GAP: f64 = 16.0;

/// How far below the edge of the screen the chip stands (16.3).
const CHIP_FROM_TOP: f64 = 22.0;

const MAIN: (f64, f64) = (1120.0, 720.0);
const MAIN_AT_LEAST: (f64, f64) = (960.0, 600.0);
/// So much of the title bar has to be on a screen that the user can take hold of it.
const TITLE_BAR: f64 = 48.0;

const BAR_WIDTH: f64 = 760.0;
pub const BAR: f64 = 76.0;
/// Between the bar and the answer under it.
pub const BAR_GAP: f64 = 12.0;
/// An answer may take up to this part of the screen.
const LONGEST_ANSWER: f64 = 0.4;

/// The window of the orb: at the bottom right, but always above the taskbar.
fn orb_at_home(screen: &Screen) -> Rect {
    let size = screen.pixels(ORB + 2.0 * ORB_EDGE);
    let edge = screen.pixels(ORB_EDGE);
    let right = screen.all.right - screen.pixels(ORB_FROM_RIGHT);
    let bottom = (screen.all.bottom - screen.pixels(ORB_FROM_BOTTOM)).min(screen.work.bottom - screen.pixels(12.0));
    Rect::at(right.min(screen.work.right - edge) + edge - size, bottom + edge - size, size, size)
}

/// The window of the orb where the user has put it, or at home if that place does not exist any more.
pub fn orb(saved: Option<Rect>, screens: &[Screen]) -> Option<Rect> {
    if let Some(saved) = saved {
        // Its middle has to be on a screen, so that the user can always reach it. Pushed further over the edge, it comes back
        // as far as that.
        let (x, y) = (saved.left + saved.width() / 2, saved.top + saved.height() / 2);
        let on = screens.iter().find(|s| s.all.contains(x, y));
        if let Some(screen) = on.or_else(|| screens.iter().find(|s| s.all.touches(&saved))) {
            let Rect { left, top, right, bottom } = screen.all;
            let (x, y) = (x.clamp(left, right - 1), y.clamp(top, bottom - 1));
            let size = screen.pixels(ORB + 2.0 * ORB_EDGE);
            return Some(Rect::at(x - size / 2, y - size / 2, size, size));
        }
    }
    screens.iter().find(|s| s.primary).or(screens.first()).map(orb_at_home)
}

/// Where a bubble beside the orb stands: on its left, or on its right if there is no room. `size` is at 100%.
pub fn bubble(orb: Rect, screens: &[Screen], size: (f64, f64)) -> Option<Rect> {
    let middle = (orb.left + orb.width() / 2, orb.top + orb.height() / 2);
    let screen = screens.iter().find(|s| s.all.contains(middle.0, middle.1)).or(screens.first())?;
    let (width, height) = (screen.pixels(size.0).min(screen.work.width()), screen.pixels(size.1));
    // The window of the orb is a little wider than its circle, and the bubble keeps its distance from the circle.
    let gap = screen.pixels(BUBBLE_GAP - ORB_EDGE);
    let left = orb.left - gap - width;
    let left = if left >= screen.work.left { left } else { orb.right + gap };
    Some(Rect::at(left, middle.1 - height / 2, width, height))
}

/// Where the small card stands: above the orb, and in line with its right edge. Below the orb if there is more room. `height` is at
/// 100%, and the card never gets higher than the room that it has.
pub fn card(orb: Rect, screens: &[Screen], height: f64) -> Option<Rect> {
    let middle = (orb.left + orb.width() / 2, orb.top + orb.height() / 2);
    let screen = screens.iter().find(|s| s.all.contains(middle.0, middle.1)).or(screens.first())?;
    let (work, edge, gap) = (screen.work, screen.pixels(ORB_EDGE), screen.pixels(CARD_GAP));
    let (width, height) = (screen.pixels(CARD).min(work.width()), screen.pixels(height));
    let (above, below) = (orb.top + edge - gap, orb.bottom - edge + gap);
    let (room_above, room_below) = (above - work.top, work.bottom - below);
    let left = (orb.right - edge - width).clamp(work.left, work.right - width);
    Some(if height <= room_above || room_above >= room_below {
        let height = height.min(room_above.max(screen.pixels(100.0)));
        Rect::at(left, above - height, width, height)
    } else {
        Rect::at(left, below, width, height.min(room_below))
    })
}

/// Where the chip stands that says that the assistant looks at the screen: in the middle, at the top.
pub fn chip(screen: &Screen, size: (f64, f64)) -> Rect {
    let (width, height) = (screen.pixels(size.0).min(screen.all.width()), screen.pixels(size.1));
    let left = screen.all.left + (screen.all.width() - width) / 2;
    Rect::at(left, screen.all.top + screen.pixels(CHIP_FROM_TOP), width, height)
}

/// Names the arrangement of the screens. The place of the orb is remembered for each arrangement.
pub fn layout(screens: &[Screen]) -> String {
    let mut parts: Vec<_> = screens.iter().map(|s| s.all.to_string()).collect();
    parts.sort();
    parts.join(";")
}

/// Where the main window stands, and how small it can be made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Main {
    pub window: Rect,
    pub at_least: (i32, i32),
}

/// The main window where the user has left it. If that place is gone, it stands in the middle of the main screen.
pub fn main_window(saved: Option<Rect>, screens: &[Screen]) -> Option<Main> {
    let reachable = |s: &&Screen, r: &Rect| s.work.contains(r.left + r.width() / 2, r.top + s.pixels(TITLE_BAR / 2.0));
    let kept = saved.and_then(|r| screens.iter().find(|s| reachable(s, &r)).map(|s| (s, Some(r))));
    let (screen, kept) = kept.or(screens.iter().find(|s| s.primary).or(screens.first()).map(|s| (s, None)))?;
    let Screen { work, .. } = screen;
    // On a small screen, or at 200%, the window cannot be as large as the design has it.
    let fits = |(width, height): (f64, f64)| {
        (screen.pixels(width).min(work.width()), screen.pixels(height).min(work.height()))
    };
    let at_least = fits(MAIN_AT_LEAST);
    let window = kept.map_or_else(
        || {
            let (width, height) = fits(MAIN);
            Rect::at(work.left + (work.width() - width) / 2, work.top + (work.height() - height) / 2, width, height)
        },
        |r| {
            let (width, height) =
                (r.width().clamp(at_least.0, work.width()), r.height().clamp(at_least.1, work.height()));
            Rect::at(r.left, r.top, width, height)
        },
    );
    Some(Main { window, at_least })
}

/// Where the quick bar stands, and how high the answer under it may get.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bar {
    pub window: Rect,
    /// For the page, so in sizes at 100%.
    pub longest_answer: f64,
}

/// `height` is how high the bar and its answer are together, at 100%.
pub fn quick_bar(screen: &Screen, pointer_y: i32, height: f64) -> Bar {
    let Screen { all, work, .. } = screen;
    let width = screen.pixels(BAR_WIDTH).min(work.width() - screen.pixels(32.0));
    // Who points at the top of the screen is reading there, so the bar stands lower.
    let part = if pointer_y < all.top + all.height() / 3 { 0.5 } else { 0.28 };
    let top = all.top + screen.pixels(f64::from(all.height()) * part / screen.scale);
    let below = work.bottom - top - screen.pixels(BAR + BAR_GAP + 16.0);
    let longest = (f64::from(all.height()) * LONGEST_ANSWER).min(f64::from(below)) / screen.scale;
    Bar {
        window: Rect::at(all.left + (all.width() - width) / 2, top, width, screen.pixels(height)),
        longest_answer: longest.max(60.0).floor(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(left: i32, top: i32, width: i32, height: i32, taskbar: i32, scale: f64) -> Screen {
        Screen {
            all: Rect::at(left, top, width, height),
            work: Rect::at(left, top, width, height - taskbar),
            scale,
            primary: left == 0 && top == 0,
        }
    }

    #[test]
    fn a_film_covers_the_whole_screen_and_a_large_window_leaves_the_taskbar() {
        let second = screen(1920, 0, 2560, 1440, 48, 1.0);
        assert!(second.all.covers(&second.all) && Rect::at(1919, -1, 2562, 1442).covers(&second.all));
        // What Windows makes as large as possible is a little wider than the free part of the screen.
        assert!(!Rect::at(1912, -8, 2576, 1408).covers(&second.all));
        assert!(!Rect::at(0, 0, 1920, 1080).covers(&second.all));
    }

    #[test]
    fn the_orb_stands_where_the_design_has_it() {
        // The picture of the design is 1440 x 900, with a taskbar of 48.
        let window = orb(None, &[screen(0, 0, 1440, 900, 48, 1.0)]).unwrap();
        let circle = (window.left + 8, window.top + 8, window.right - 8, window.bottom - 8);
        assert_eq!(circle, (1440 - 28 - 76, 900 - 72 - 76, 1440 - 28, 900 - 72));
    }

    #[test]
    fn the_orb_keeps_its_distance_on_a_dense_screen_and_above_a_high_taskbar() {
        let window = orb(None, &[screen(0, 0, 1920, 1080, 72, 1.5)]).unwrap();
        assert_eq!((window.width(), window.right), (138, 1920 - 42 + 12));
        let high = orb(None, &[screen(0, 0, 1920, 1080, 200, 1.0)]).unwrap();
        assert!(high.bottom - 8 <= 880 - 12);
    }

    #[test]
    fn the_orb_comes_back_to_its_place_only_if_that_is_on_a_screen() {
        let two = [screen(0, 0, 1920, 1080, 48, 1.0), screen(1920, 0, 2560, 1440, 48, 1.25)];
        let saved = "3000,500,3092,592".parse().ok();
        let far = orb(saved, &two).unwrap();
        assert_eq!((far.left, far.top, far.width()), (2989, 489, 115), "it takes the scale of the screen it is on");
        assert_eq!(orb(saved, &two[..1]), orb(None, &two[..1]), "the second screen is gone");
        assert_eq!(orb(None, &[]), None);
        let pushed = orb("1890,500,1982,592".parse().ok(), &two[..1]).unwrap();
        assert_eq!((pushed.left, pushed.top), (1919 - 46, 500), "pushed over the edge, half of it stays in sight");
    }

    #[test]
    fn a_place_is_read_only_if_it_makes_sense() {
        let place = Rect::at(-100, 80, 1220, 800);
        assert_eq!(place.to_string().parse(), Ok(place));
        for wrong in ["", "1,2,3", "1,2,3,4,5", "a,b,c,d", "10,10,10,20", "10,10,5,20", "0,0,2000000000,10"] {
            assert_eq!(wrong.parse::<Rect>(), Err(()), "{wrong}");
        }
    }

    #[test]
    fn a_bubble_stands_beside_the_orb() {
        let screens = [screen(0, 0, 1440, 900, 48, 1.0)];
        let window = orb(None, &screens).unwrap();
        let left = bubble(window, &screens, (246.0, 42.0)).unwrap();
        assert_eq!((left.right, left.top + 21), (1440 - 28 - 76 - 12, 900 - 72 - 38), "as in the design");
        let moved = Rect::at(10, 300, 92, 92);
        assert_eq!(bubble(moved, &screens, (246.0, 42.0)).unwrap().left, 10 + 92 + 4, "no room on the left");
    }

    #[test]
    fn the_card_stands_above_the_orb_and_never_leaves_the_screen() {
        let screens = [screen(0, 0, 1440, 900, 48, 1.0)];
        let window = orb(None, &screens).unwrap();
        let first = card(window, &screens, 436.0).unwrap();
        assert_eq!((first.right, first.bottom, first.width()), (1440 - 28, 900 - 164, 400), "as in the design");
        let long = card(window, &screens, 2_000.0).unwrap();
        assert_eq!((long.top, long.bottom), (0, 900 - 164), "it scrolls inside");
        let at_the_top = card(Rect::at(700, 0, 92, 92), &screens, 300.0).unwrap();
        assert_eq!((at_the_top.top, at_the_top.height()), (92 - 8 + 16, 300), "no room above");
        assert_eq!(card(Rect::at(-40, 600, 92, 92), &screens, 300.0).unwrap().left, 0);
        let dense = [screen(0, 0, 1920, 1080, 72, 1.5)];
        assert_eq!(card(orb(None, &dense).unwrap(), &dense, 200.0).unwrap().width(), 600);
    }

    #[test]
    fn the_chip_stands_in_the_middle_at_the_top() {
        assert_eq!(chip(&screen(0, 0, 1440, 900, 48, 1.0), (262.0, 40.0)), Rect::at(589, 22, 262, 40));
        assert_eq!(chip(&screen(1920, -200, 2560, 1440, 72, 2.0), (200.0, 40.0)), Rect::at(3000, -156, 400, 80));
    }

    #[test]
    fn the_main_window_comes_back_to_where_it_was() {
        let two = [screen(0, 0, 1920, 1080, 48, 1.0), screen(1920, 0, 2560, 1440, 48, 1.25)];
        let first = main_window(None, &two).unwrap();
        assert_eq!((first.window, first.at_least), (Rect::at(400, 156, 1120, 720), (960, 600)));
        let saved = Rect::at(2100, 200, 1500, 1000);
        let second = main_window(Some(saved), &two).unwrap();
        assert_eq!((second.window, second.at_least), (saved, (1200, 750)));
        assert_eq!(main_window(Some(saved), &two[..1]).unwrap(), first, "the second screen is gone");
        assert_eq!(
            main_window(Some(Rect::at(100, 1070, 1120, 720)), &two).unwrap(),
            first,
            "its title bar is out of reach"
        );
    }

    #[test]
    fn the_main_window_fits_on_a_small_screen() {
        let small = main_window(None, &[screen(0, 0, 1920, 1080, 96, 2.0)]).unwrap();
        assert_eq!((small.window, small.at_least), (Rect::at(0, 0, 1920, 984), (1920, 984)));
    }

    #[test]
    fn each_arrangement_of_the_screens_has_its_own_name() {
        let (a, b) = (screen(0, 0, 1920, 1080, 48, 1.0), screen(1920, 0, 2560, 1440, 48, 1.25));
        assert_eq!(layout(&[a, b]), layout(&[b, a]));
        assert_ne!(layout(&[a, b]), layout(&[a]));
    }

    #[test]
    fn the_quick_bar_stands_in_the_middle_a_good_quarter_down() {
        let bar = quick_bar(&screen(0, 0, 1440, 900, 48, 1.0), 600, BAR);
        assert_eq!(bar.window, Rect::at(340, 252, 760, 76));
        assert!((bar.longest_answer - 360.0).abs() < 1.0);
        let dense = quick_bar(&screen(1920, -200, 2560, 1440, 72, 1.5), 1000, 200.0);
        assert_eq!((dense.window.width(), dense.window.height()), (1140, 300));
        assert_eq!(dense.window.left + dense.window.width() / 2, 1920 + 1280);
    }

    #[test]
    fn the_quick_bar_gives_way_to_what_is_read_at_the_top() {
        let screen = screen(0, 0, 1920, 1080, 48, 1.0);
        let bar = quick_bar(&screen, 100, BAR);
        assert_eq!(bar.window.top, 540);
        assert!(
            f64::from(bar.window.bottom) + BAR_GAP + bar.longest_answer <= 1032.0,
            "the longest answer still ends above the taskbar"
        );
    }

    #[test]
    fn the_quick_bar_fits_on_a_small_screen() {
        let bar = quick_bar(&screen(0, 0, 1366, 768, 60, 2.0), 700, BAR);
        assert_eq!(bar.window.width(), 1366 - 64);
        assert!(bar.window.left > 0 && bar.longest_answer >= 60.0);
    }
}
