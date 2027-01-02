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

/// The small windows are larger than what one sees in them, by this much on each side. Windows cuts a window along whole pixels, which would
/// break a thin round line, so the page draws the edge, with a soft shadow. Around the bar and the card, there is also the light. The style
/// of the pages has the same numbers (`--edge`, `--soft`). All places and sizes here are those of the windows.
pub const EDGE: f64 = 16.0;
pub const SOFT: f64 = 8.0;

/// The circle of the floating orb.
pub const ORB: f64 = 76.0;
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
    let size = screen.pixels(ORB + 2.0 * SOFT);
    let edge = screen.pixels(SOFT);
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
            let size = screen.pixels(ORB + 2.0 * SOFT);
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
    // Both windows are a little larger than what one sees, and that is what keeps its distance.
    let (gap, soft) = (screen.pixels(BUBBLE_GAP - 2.0 * SOFT), screen.pixels(SOFT));
    let left = orb.left - gap - width;
    let left = if left + soft >= screen.work.left { left } else { orb.right + gap };
    Some(Rect::at(left, middle.1 - height / 2, width, height))
}

/// Where the window of the small card stands: the card is above the orb, and in line with its right edge. Below the orb if there is more
/// room. `height` is that of the window at 100%, and the card never gets higher than the room that it has.
pub fn card(orb: Rect, screens: &[Screen], height: f64) -> Option<Rect> {
    let middle = (orb.left + orb.width() / 2, orb.top + orb.height() / 2);
    let screen = screens.iter().find(|s| s.all.contains(middle.0, middle.1)).or(screens.first())?;
    let (work, soft, edge, gap) = (screen.work, screen.pixels(SOFT), screen.pixels(EDGE), screen.pixels(CARD_GAP));
    // Only the light may reach beyond the screen or over the taskbar.
    let width = screen.pixels(CARD).min(work.width()) + 2 * edge;
    let height = screen.pixels(height);
    let (above, below) = (orb.top + soft - gap + edge, orb.bottom - soft + gap - edge);
    let (room_above, room_below) = (above - work.top + edge, work.bottom + edge - below);
    let left = (orb.right - soft + edge - width).clamp(work.left - edge, work.right + edge - width);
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
    Rect::at(left, screen.all.top + screen.pixels(CHIP_FROM_TOP - SOFT), width, height)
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

/// Where the window of the quick bar stands, and how high the answer under it may get.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bar {
    pub window: Rect,
    /// For the page, so in sizes at 100%.
    pub longest_answer: f64,
}

/// How high the window of the bar is when its page needs this height, with the room around it. Rounded in the same way as by [`quick_bar`],
/// so that a bar without an answer keeps exactly the size with which it has opened.
pub fn bar_height(screen: &Screen, height: f64) -> i32 {
    let answer = (height.min(2_000.0) - BAR - 2.0 * EDGE).max(0.0);
    screen.pixels(BAR) + 2 * screen.pixels(EDGE) + screen.pixels(answer)
}

/// Where the left side of the bar has to be so that the card does not lie over its right end or over its answer. On a small screen, both
/// have no room beside each other. Then the bar goes as far to the left as it can. `bar` and `card` are the places of their windows, and
/// `longest` is how high the answer can get.
pub fn beside_the_card(screen: &Screen, bar: Rect, longest: f64, card: Rect) -> i32 {
    let edge = screen.pixels(EDGE);
    let (bar_bottom, card_left) = (bar.top + edge + screen.pixels(BAR + BAR_GAP + longest), card.left + edge);
    let meets = bar.top + edge < card.bottom - edge && card.top + edge < bar_bottom && bar.left < card.right;
    let over = bar.right - edge + screen.pixels(BAR_GAP) - card_left;
    if meets && over > 0 { (bar.left - over).max(screen.work.left).min(bar.left) } else { bar.left }
}

/// Its window, as long as there is no answer.
pub fn quick_bar(screen: &Screen, pointer_y: i32) -> Bar {
    let Screen { all, work, .. } = screen;
    let width = screen.pixels(BAR_WIDTH).min(work.width() - screen.pixels(32.0));
    // Who points at the top of the screen is reading there, so the bar stands lower.
    let part = if pointer_y < all.top + all.height() / 3 { 0.5 } else { 0.28 };
    let top = all.top + screen.pixels(f64::from(all.height()) * part / screen.scale);
    let below = work.bottom - top - screen.pixels(BAR + BAR_GAP + 16.0);
    let longest = (f64::from(all.height()) * LONGEST_ANSWER).min(f64::from(below)) / screen.scale;
    let edge = screen.pixels(EDGE);
    let (left, height) = (all.left + (all.width() - width) / 2, screen.pixels(BAR));
    Bar {
        window: Rect::at(left - edge, top - edge, width + 2 * edge, height + 2 * edge),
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

    /// What one sees of a window.
    fn seen(window: Rect, edge: i32) -> Rect {
        Rect::at(window.left + edge, window.top + edge, window.width() - 2 * edge, window.height() - 2 * edge)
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
        let left = seen(bubble(window, &screens, (262.0, 58.0)).unwrap(), 8);
        assert_eq!(
            (left.right, left.top + 21, left.width()),
            (1440 - 28 - 76 - 12, 900 - 72 - 38, 246),
            "as in the design"
        );
        let moved = Rect::at(10, 300, 92, 92);
        let right = seen(bubble(moved, &screens, (262.0, 58.0)).unwrap(), 8);
        assert_eq!(right.left, 10 + 92 - 8 + 12, "no room on the left");
    }

    #[test]
    fn the_card_stands_above_the_orb_and_never_leaves_the_screen() {
        let screens = [screen(0, 0, 1440, 900, 48, 1.0)];
        let window = orb(None, &screens).unwrap();
        let first = seen(card(window, &screens, 436.0 + 32.0).unwrap(), 16);
        assert_eq!((first.right, first.bottom, first.width()), (1440 - 28, 900 - 164, 400), "as in the design");
        assert_eq!(first.height(), 436);
        let long = seen(card(window, &screens, 2_000.0).unwrap(), 16);
        assert_eq!((long.top, long.bottom), (0, 900 - 164), "it scrolls inside");
        let at_the_top = seen(card(Rect::at(700, 0, 92, 92), &screens, 332.0).unwrap(), 16);
        assert_eq!((at_the_top.top, at_the_top.height()), (92 - 8 + 16, 300), "no room above");
        assert_eq!(seen(card(Rect::at(-40, 600, 92, 92), &screens, 332.0).unwrap(), 16).left, 0);
        let under = seen(card(Rect::at(700, 100, 92, 92), &screens, 2_000.0).unwrap(), 16);
        assert_eq!((under.top, under.bottom), (200, 852), "down to the taskbar");
        let dense = [screen(0, 0, 1920, 1080, 72, 1.5)];
        assert_eq!(seen(card(orb(None, &dense).unwrap(), &dense, 232.0).unwrap(), 24).width(), 600);
    }

    #[test]
    fn the_chip_stands_in_the_middle_at_the_top() {
        let first = chip(&screen(0, 0, 1440, 900, 48, 1.0), (278.0, 56.0));
        assert_eq!(seen(first, 8), Rect::at(589, 22, 262, 40));
        let dense = chip(&screen(1920, -200, 2560, 1440, 72, 2.0), (216.0, 56.0));
        assert_eq!(seen(dense, 16), Rect::at(3000, -156, 400, 80));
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
        let bar = quick_bar(&screen(0, 0, 1440, 900, 48, 1.0), 600);
        assert_eq!(seen(bar.window, 16), Rect::at(340, 252, 760, 76));
        assert!((bar.longest_answer - 360.0).abs() < 1.0);
        let dense = quick_bar(&screen(1920, -200, 2560, 1440, 72, 1.5), 1000);
        assert_eq!((dense.window.width(), dense.window.height()), (1140 + 48, 114 + 48));
        assert_eq!(dense.window.left + dense.window.width() / 2, 1920 + 1280);
    }

    #[test]
    fn the_quick_bar_gives_way_to_what_is_read_at_the_top() {
        let screen = screen(0, 0, 1920, 1080, 48, 1.0);
        let bar = quick_bar(&screen, 100);
        assert_eq!(bar.window.top + 16, 540);
        assert!(
            f64::from(bar.window.bottom) + BAR_GAP + bar.longest_answer <= 1032.0,
            "the longest answer still ends above the taskbar"
        );
    }

    #[test]
    fn on_a_small_screen_the_bar_makes_room_for_the_card() {
        // A laptop with a full-HD screen at 150%.
        let small = screen(0, 0, 1920, 1080, 72, 1.5);
        let orb = orb(None, &[small]).unwrap();
        let (bar, card) = (quick_bar(&small, 700), card(orb, &[small], 420.0).unwrap());
        assert!(bar.window.right - 24 > card.left + 24, "without that, they would lie over each other");
        let left = beside_the_card(&small, bar.window, bar.longest_answer, card);
        assert!(left < bar.window.left && left >= 0);
        assert!(left + bar.window.width() - 24 <= card.left + 24, "the bar ends where the card begins");
        // On a large one, there is room enough, and a card that lies deeper than the longest answer is in nobody's way.
        let large = screen(0, 0, 2560, 1440, 48, 1.0);
        let (bar, far) = (quick_bar(&large, 1_000), Rect::at(2_100, 900, 432, 400));
        assert_eq!(beside_the_card(&large, bar.window, bar.longest_answer, far), bar.window.left);
        let below = Rect::at(bar.window.left + 300, 1_300, 432, 100);
        assert_eq!(beside_the_card(&large, bar.window, 300.0, below), bar.window.left);
        // Too small for both.
        let tiny = screen(0, 0, 1366, 768, 60, 2.0);
        let bar = quick_bar(&tiny, 700);
        assert_eq!(beside_the_card(&tiny, bar.window, 60.0, Rect::at(500, 100, 800, 500)), 0);
    }

    #[test]
    fn the_quick_bar_fits_on_a_small_screen() {
        // Its page asks for the same height as soon as it opens, and then nothing may change.
        for percent in 100..=300 {
            let screen = screen(0, 0, 3840, 2160, 72, f64::from(percent) / 100.0);
            assert_eq!(bar_height(&screen, BAR + 2.0 * EDGE), quick_bar(&screen, 700).window.height(), "{percent}%");
            assert!(bar_height(&screen, 400.0) > bar_height(&screen, 300.0));
        }
        let bar = quick_bar(&screen(0, 0, 1366, 768, 60, 2.0), 700);
        assert_eq!(bar.window.width(), 1366);
        assert!(bar.window.left >= 0 && bar.longest_answer >= 60.0);
    }
}
