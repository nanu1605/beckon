//! The windows: the floating orb, the bubble and the card beside it, the quick bar, the chip and the main window (spec 13.1, 13.2).
//!
//! The small ones never take the focus by themselves. Tauri's own `show()` would, so they are shown and hidden through `win`,
//! and Tauri is never told about it. For the same reason nothing about them is changed through Tauri later.

use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicIsize, Ordering::SeqCst},
    },
    time::Duration,
};

use beckon_core::{
    glass::Behind,
    place::{self, EDGE, ORB, Rect, SOFT},
    talk::Event,
};
use beckon_protocol::{identity::SHORT_NAME, short_name};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent, async_runtime::spawn, window::Color,
};
use windows::Win32::Foundation::HWND;

use crate::{
    app::{App, AppEvent},
    glass,
    win::{self, Shape},
};

pub const ORB_WINDOW: &str = "orb";
pub const NUDGE: &str = "nudge";
pub const CARD: &str = "card";
const CHIP: &str = "chip";
pub const QUICK_BAR: &str = "quick-bar";
pub const MAIN: &str = "main";

pub struct Surfaces {
    app: AppHandle,
    bar_is_open: AtomicBool,
    /// How high the answer under the open bar can be.
    longest_answer: Mutex<f64>,
    /// Who had the focus before the quick bar. To anybody but Windows, a window is only a number.
    before: AtomicIsize,
    main_is_coming: AtomicBool,
    /// Whether the user is moving the orb, and whether Windows has said meanwhile that the button is down. It says nothing
    /// while a program with administrator rights is in front.
    dragging: AtomicBool,
    button_seen: AtomicBool,
    /// Where the main window stood when it was last seen at its normal size.
    main_place: Mutex<Option<Rect>>,
    /// Whether the page of the main window sleeps, because the window is minimised.
    main_sleeps: AtomicBool,
    /// How high the content of the card is, once its page has said so.
    card_height: Mutex<Option<f64>>,
    /// The window of the card is on its way out, which takes a moment. So does making it, and there can be only one.
    card_goes: AtomicBool,
    card_comes: AtomicBool,
    /// Whether the orb may be seen at all, and whether the main window has its glass now.
    orb_shown: AtomicBool,
    has_glass: AtomicBool,
}

/// So often the bar looks again who has the keyboard.
const LOOKS: u32 = 5;
/// The page needs less than half of this to fold the bar into its orb. After this, its window goes in any case.
const FOLDS: Duration = Duration::from_millis(450);

/// Where a window can be put again later: its corner, and its size without the invisible border that Windows adds.
fn restorable(window: &WebviewWindow) -> Option<Rect> {
    let (PhysicalPosition { x, y }, PhysicalSize { width, height }) =
        (window.outer_position().ok()?, window.inner_size().ok()?);
    Some(Rect { left: x, top: y, right: x + i32::try_from(width).ok()?, bottom: y + i32::try_from(height).ok()? })
}

impl Surfaces {
    pub fn new(app: &AppHandle) -> Self {
        Self {
            app: app.clone(),
            bar_is_open: AtomicBool::new(false),
            longest_answer: Mutex::new(320.0),
            before: AtomicIsize::new(0),
            main_is_coming: AtomicBool::new(false),
            dragging: AtomicBool::new(false),
            button_seen: AtomicBool::new(false),
            main_place: Mutex::new(None),
            main_sleeps: AtomicBool::new(false),
            card_height: Mutex::new(None),
            card_goes: AtomicBool::new(false),
            card_comes: AtomicBool::new(false),
            orb_shown: AtomicBool::new(false),
            has_glass: AtomicBool::new(false),
        }
    }

    fn window(&self, label: &str) -> Option<(WebviewWindow, HWND)> {
        let window = self.app.get_webview_window(label)?;
        let handle = window.hwnd().ok()?;
        Some((window, handle))
    }

    pub fn state(&self) -> tauri::State<'_, App> {
        self.app.state::<App>()
    }

    /// Does something with a window on the main thread, where all windows live.
    pub fn on_main_thread(&self, work: impl FnOnce(&Self) + Send + 'static) {
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || work(&app.state::<App>().surfaces));
    }

    /// Makes one of the small windows. It cannot be seen until it is put in its place.
    fn create(&self, label: &str, title: &str, focusable: bool) -> tauri::Result<WebviewWindow> {
        let window = WebviewWindowBuilder::new(&self.app, label, WebviewUrl::App(format!("{label}.html").into()))
            .title(title)
            .inner_size(92.0, 92.0)
            .decorations(false)
            .transparent(true)
            .no_redirection_bitmap(win::needs_no_picture_of_its_own())
            .shadow(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .focusable(focusable)
            .browser_accelerator_keys(false)
            .build()?;
        if let Ok(handle) = window.hwnd() {
            win::prepare_small(handle);
        }
        self.watch_the_browser(&window);
        Ok(window)
    }

    fn watch_the_browser(&self, window: &WebviewWindow) {
        let app = self.app.clone();
        win::watch_the_browser(window, move || app.state::<App>().browser_is_gone());
    }

    /// Makes the orb and the quick bar. The bar is made in advance, because it has to be there within 100 ms (8.8). Never
    /// to be called on the main thread, where making a window can wait for itself.
    pub fn create_small(&self) -> tauri::Result<()> {
        if self.window(ORB_WINDOW).is_none() {
            // It is there as soon as its page is, and it is seen when `show_orb` says so.
            self.create(ORB_WINDOW, SHORT_NAME, false)?;
            self.orb_shown.store(false, SeqCst);
            self.on_main_thread(|surfaces| {
                if let Some((window, handle)) = surfaces.window(ORB_WINDOW)
                    && !surfaces.orb_shown.load(SeqCst)
                {
                    win::hide(handle);
                    let _ = window.as_ref().hide();
                }
            });
            self.state().look_changes.notify_one();
            // Windows listens only to an app of which one sees something, so the orb is asked whether the PC may shut down.
            self.on_main_thread(|surfaces| {
                if let Some((_, handle)) = surfaces.window(ORB_WINDOW) {
                    let app = surfaces.app.clone();
                    win::end::watch(handle, move |wants| app.state::<App>().windows_ends(wants));
                }
            });
        }
        if self.window(QUICK_BAR).is_none() {
            let bar = self.create(QUICK_BAR, concat!(short_name!(), " quick bar"), true)?;
            self.on_main_thread(Self::hide_bar);
            let app = self.app.clone();
            bar.on_window_event(move |event| match event {
                WindowEvent::Focused(false) => app.state::<App>().surfaces.bar_has_lost_the_keyboard(0),
                // Alt + F4 does too. The window itself has to stay, or the shortcut would find none any more.
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    app.state::<App>().surfaces.close_quick_bar("window");
                    app.state::<App>().talk(Event::Escape);
                }
                _ => {}
            });
        }
        Ok(())
    }

    /// Takes the small windows away, because nobody is signed in any more.
    pub fn remove_small(&self) {
        self.bar_is_open.store(false, SeqCst);
        for label in [ORB_WINDOW, QUICK_BAR, NUDGE, CARD, CHIP] {
            if let Some((window, _)) = self.window(label) {
                let _ = window.destroy();
            }
        }
    }

    /// Nothing is being done any more. Has to be called on the main thread.
    pub fn windows_may_end(&self) {
        if let Some((_, handle)) = self.window(ORB_WINDOW) {
            win::end::allow(handle);
        }
    }

    // The orb.

    fn orb_key() -> String {
        format!("orb {}", place::layout(&win::screens()))
    }

    /// Puts the orb where it belongs: where the user has left it on these screens, or at the bottom right.
    pub fn place_orb(&self) {
        let Some((_, handle)) = self.window(ORB_WINDOW) else { return };
        let screens = win::screens();
        let saved = self.state().settings.get(&Self::orb_key()).and_then(|text| text.parse().ok());
        if let Some(place) = place::orb(saved, &screens) {
            win::put(handle, place, f64::from(place.width()) / (ORB + 2.0 * SOFT), Shape::Circle);
        }
        self.place_card();
    }

    /// Lets the orb come or go (13.2, 13.7). Its window stays where it is, because the card and the bubble stand beside it, also if nobody
    /// sees it. Its page sleeps meanwhile (13.10).
    pub fn show_orb(&self, on: bool) {
        if self.window(ORB_WINDOW).is_none() || self.orb_shown.swap(on, SeqCst) == on {
            return;
        }
        self.on_main_thread(move |surfaces| {
            let Some((window, handle)) = surfaces.window(ORB_WINDOW) else { return };
            if on {
                let _ = window.as_ref().show();
                win::show(handle);
            } else {
                win::hide(handle);
                let _ = window.as_ref().hide();
            }
        });
    }

    /// Lets the orb follow the mouse until the button is released. Windows itself would move a window that never takes the
    /// focus only at the end.
    pub fn drag_orb(&self) {
        let Some(grip) = self.window(ORB_WINDOW).and_then(|(_, handle)| win::grip(handle)) else { return };
        if self.dragging.swap(true, SeqCst) {
            return;
        }
        self.button_seen.store(false, SeqCst);
        let app = self.app.clone();
        spawn(async move {
            let state = app.state::<App>();
            while state.surfaces.dragging.load(SeqCst) {
                state.surfaces.on_main_thread(move |surfaces| surfaces.follow_the_pointer(grip));
                tokio::time::sleep(Duration::from_millis(8)).await;
            }
        });
    }

    fn follow_the_pointer(&self, grip: (i32, i32)) {
        if win::main_button_is_down() {
            self.button_seen.store(true, SeqCst);
        } else if self.button_seen.load(SeqCst) {
            self.drop_orb();
            return;
        }
        match self.window(ORB_WINDOW) {
            Some((_, handle)) if self.dragging.load(SeqCst) => win::follow_the_pointer(handle, grip),
            Some(_) => {}
            None => self.dragging.store(false, SeqCst),
        }
    }

    /// The button is up again, so the orb stays where it is from now on.
    pub fn drop_orb(&self) {
        let Some((_, handle)) = self.window(ORB_WINDOW) else { return };
        if self.dragging.swap(false, SeqCst)
            && let Some(place) = win::place_of(handle)
        {
            self.state().settings.set(&Self::orb_key(), &place.to_string());
            // On a screen with another scale, it needs another size.
            self.place_orb();
        }
    }

    // The bubble beside the orb.

    pub fn create_nudge(&self) -> tauri::Result<()> {
        if self.window(NUDGE).is_none() {
            self.create(NUDGE, SHORT_NAME, false)?;
        }
        Ok(())
    }

    /// The page says how large its words are, and then the bubble appears.
    pub fn size_nudge(&self, width: f64, height: f64) {
        let (Some((_, bubble)), Some((_, orb))) = (self.window(NUDGE), self.window(ORB_WINDOW)) else { return };
        let (Some(orb), screens) = (win::place_of(orb), win::screens()) else { return };
        let size = (width.clamp(20.0, 620.0), height.clamp(20.0, 220.0));
        if let Some(place) = place::bubble(orb, &screens, size) {
            win::put(bubble, place, f64::from(place.height()) / size.1, Shape::Bubble);
        }
    }

    pub fn remove_nudge(&self) {
        if let Some((window, _)) = self.window(NUDGE) {
            let _ = window.destroy();
        }
    }

    // The card above the orb, for what waits for the user and for a longer task. It never takes the focus by itself, but a click gives it
    // the focus, so that its buttons can be held with the keyboard too (10.4).

    pub fn create_card(&self) -> tauri::Result<()> {
        // A task can speak again while its window is still being made.
        if self.window(CARD).is_some() || self.card_comes.swap(true, SeqCst) {
            return Ok(());
        }
        *self.card_height.lock().expect("no other thread has failed here") = None;
        self.card_goes.store(false, SeqCst);
        let app = self.app.clone();
        let made = self.create(CARD, SHORT_NAME, true).map(|card| {
            card.on_window_event(move |event| {
                // Alt + F4 may not take only the window away. The question would wait on, and nobody would see it.
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    app.state::<App>().close_the_card();
                }
            });
        });
        self.card_comes.store(false, SeqCst);
        made
    }

    /// A click has given the card the keyboard. Whoever has clicked goes on typing where they were.
    pub fn leave_card(&self) {
        let Some((_, card)) = self.window(CARD) else { return };
        if win::foreground() != card {
            return;
        }
        let small = [CARD, QUICK_BAR, ORB_WINDOW, NUDGE, CHIP];
        let small: Vec<isize> =
            small.into_iter().filter_map(|label| self.window(label)).map(|(_, window)| window.0 as isize).collect();
        if let Some(has_worked) = beckon_pc::apps::give_back(card.0 as isize, &small) {
            self.state().log.event_with("card.left", if has_worked { "yes" } else { "no" });
        }
    }

    pub fn card_goes(&self) -> bool {
        self.card_goes.load(SeqCst) && self.window(CARD).is_some()
    }

    /// The page says how high its content is, and then the card appears.
    pub fn size_card(&self, height: f64) {
        *self.card_height.lock().expect("no other thread has failed here") = Some(height.clamp(40.0, 2_000.0));
        self.place_card();
    }

    fn place_card(&self) {
        let height = *self.card_height.lock().expect("no other thread has failed here");
        let (Some((_, card)), Some((_, orb)), Some(height)) = (self.window(CARD), self.window(ORB_WINDOW), height)
        else {
            return;
        };
        let Some(orb) = win::place_of(orb) else { return };
        if let Some(place) = place::card(orb, &win::screens(), height) {
            win::put(card, place, f64::from(place.width()) / (place::CARD + 2.0 * EDGE), Shape::Card);
            self.make_room_for_the_card();
        }
    }

    /// On a small screen, the card would lie over the right end of the bar and over its answer, so the bar goes to the left.
    fn make_room_for_the_card(&self) {
        let (Some((_, card)), Some((_, bar))) = (self.window(CARD), self.window(QUICK_BAR)) else { return };
        let (Some(card), Some(now), Some(screen)) = (win::place_of(card), win::place_of(bar), win::screen_of(bar))
        else {
            return;
        };
        let longest = *self.longest_answer.lock().expect("no other thread has failed here");
        let left = place::beside_the_card(&screen, now, longest, card);
        if self.bar_is_open() && left != now.left {
            win::put(bar, Rect { left, right: left + now.width(), ..now }, screen.scale, Shape::Bar);
        }
    }

    pub fn remove_card(&self) {
        if let Some((window, _)) = self.window(CARD) {
            self.card_goes.store(true, SeqCst);
            let _ = window.destroy();
        }
    }

    // The chip that says that the assistant looks at the screen (16.3).

    pub fn create_chip(&self) -> tauri::Result<()> {
        if self.window(CHIP).is_none() {
            self.create(CHIP, SHORT_NAME, false)?;
        }
        Ok(())
    }

    /// The page says how large its words are, and then the chip appears on the screen that is looked at.
    pub fn size_chip(&self, width: f64, height: f64) {
        let Some((_, chip)) = self.window(CHIP) else { return };
        let looked_at = self.before().map_or_else(win::foreground, |window| HWND(window as *mut _));
        if let Some(screen) = win::screen_of(looked_at) {
            let size = (width.clamp(20.0, 820.0), height.clamp(20.0, 120.0));
            win::put(chip, place::chip(&screen, size), screen.scale, Shape::Chip);
        }
    }

    pub fn remove_chip(&self) {
        if let Some((window, _)) = self.window(CHIP) {
            let _ = window.destroy();
        }
    }

    // The quick bar.

    /// The window that the user worked in before they opened the bar. Nothing if it is closed.
    pub fn before(&self) -> Option<isize> {
        self.bar_is_open().then(|| self.before.load(SeqCst)).filter(|window| *window != 0)
    }

    /// Opens the quick bar on the screen with the mouse, and lets the user type at once.
    pub fn open_quick_bar(&self) {
        let Some((window, handle)) = self.window(QUICK_BAR) else { return };
        if !self.bar_is_open.swap(true, SeqCst) {
            self.state().nothing_found();
            self.before.store(win::foreground().0 as isize, SeqCst);
            if let Some((screen, pointer_y)) = win::screen_with_the_mouse() {
                let bar = place::quick_bar(&screen, pointer_y);
                win::put(handle, bar.window, screen.scale, Shape::Bar);
                *self.longest_answer.lock().expect("no other thread has failed here") = bar.longest_answer;
                self.make_room_for_the_card();
            }
            let _ = window.as_ref().show();
            win::show(handle);
            self.tell_whether_bar_is_open();
        }
        win::may_come_to_the_front();
        let _ = window.set_focus();
    }

    pub fn bar_is_open(&self) -> bool {
        self.bar_is_open.load(SeqCst)
    }

    /// Its page shows nothing until it hears this. If it was opened before the page was ready, the page hears it then.
    pub fn tell_whether_bar_is_open(&self) {
        if self.bar_is_open.load(SeqCst) {
            let longest_answer = *self.longest_answer.lock().expect("no other thread has failed here");
            self.state().tell(QUICK_BAR, AppEvent::Opened { longest_answer });
        }
    }

    /// The page says how high the bar and the answer are together, with the room around them. The bar itself stays where it is.
    pub fn size_quick_bar(&self, height: f64) {
        let Some((_, handle)) = self.window(QUICK_BAR) else { return };
        let (Some(now), Some(screen)) = (win::place_of(handle), win::screen_of(handle)) else { return };
        let (scale, height) = (screen.scale, place::bar_height(&screen, height));
        // When the bar opens, its window has the right size already. To change it would only disturb the pictures of the opening.
        if self.bar_is_open.load(SeqCst) && now.height() != height {
            win::put(handle, Rect { bottom: now.top + height, ..now }, scale, Shape::Bar);
        }
    }

    /// A click anywhere else closes the bar (13.2). But it is its page that says so, and it also says so when it alone has lost the
    /// keyboard for a moment. As long as no other program is in front, nobody has clicked anywhere else. So the bar stays, and gets the
    /// keyboard back. Without that, the page would not notice the next click either.
    fn bar_has_lost_the_keyboard(&self, looked: u32) {
        let Some((window, handle)) = self.window(QUICK_BAR).filter(|_| self.bar_is_open()) else { return };
        let front = win::foreground();
        // While one window goes and the next one comes, there is none in front.
        if front.is_invalid() && looked < LOOKS {
            let app = self.app.clone();
            spawn(async move {
                tokio::time::sleep(Duration::from_millis(30)).await;
                app.state::<App>()
                    .surfaces
                    .on_main_thread(move |surfaces| surfaces.bar_has_lost_the_keyboard(looked + 1));
            });
            return;
        }
        // These never take the keyboard.
        let is_ours = |label| self.window(label).is_some_and(|(_, one)| one == front);
        let whose = if front == handle {
            "bar"
        } else if front.is_invalid() {
            "nobody"
        } else if [ORB_WINDOW, NUDGE, CHIP].into_iter().any(is_ours) {
            "small"
        } else {
            // Another app, or the one that the user has come from
            let is_before = front.0 as isize == self.before.load(SeqCst);
            return self.close_quick_bar(if is_before { "before" } else { "elsewhere" });
        };
        self.state().log.event_with("bar.keyboard_back", whose);
        win::may_come_to_the_front();
        let _ = if whose == "bar" { window.as_ref().set_focus() } else { window.set_focus() };
    }

    /// `why` is only for the log.
    pub fn close_quick_bar(&self, why: &'static str) {
        if !self.bar_is_open.swap(false, SeqCst) {
            return;
        }
        self.state().log.event_with("bar.closed", why);
        let Some((_, handle)) = self.window(QUICK_BAR) else { return };
        // Windows keeps the last picture of a hidden page, and shows it for a moment when the window comes back. So the page folds
        // the bar into its orb and empties itself first, and then it says that its window can go. The user's own window has the keyboard
        // again at once.
        self.state().tell(QUICK_BAR, AppEvent::Closed);
        self.state().nothing_found();
        if win::foreground() == handle {
            win::give_back(HWND(self.before.load(SeqCst) as *mut _));
        }
        // It goes in any case, also if the page is stuck.
        let app = self.app.clone();
        spawn(async move {
            tokio::time::sleep(FOLDS).await;
            app.state::<App>().surfaces.on_main_thread(Self::hide_closed_bar);
        });
    }

    pub fn hide_closed_bar(&self) {
        if !self.bar_is_open.load(SeqCst) {
            self.hide_bar();
        }
    }

    /// Hides the window, and lets the page in it sleep (13.10).
    fn hide_bar(&self) {
        if let Some((window, handle)) = self.window(QUICK_BAR) {
            win::hide(handle);
            let _ = window.as_ref().hide();
        }
    }

    // The main window.

    pub fn main_is_open(&self) -> bool {
        self.window(MAIN).is_some()
    }

    /// Whether nobody can see anything of the main window, because others lie over it.
    pub fn main_is_covered(&self) -> bool {
        self.window(MAIN).is_some_and(|(_, handle)| win::is_covered(handle))
    }

    /// Whether the user works in the main window.
    pub fn main_is_in_front(&self) -> bool {
        self.window(MAIN).is_some_and(|(_, handle)| win::foreground() == handle)
    }

    /// Gives the main window its glass, or takes it away. Has to be called on the main thread.
    pub fn dress_main(&self) {
        let Some((_, handle)) = self.window(MAIN) else { return };
        let on = self.state().view.lock().expect("no other thread has failed with the state of the app").glass;
        if self.has_glass.swap(on, SeqCst) == on {
            return;
        }
        if !on {
            glass::end(handle);
        } else if !glass::begin(handle) {
            self.state().log.event("glass.unknown");
        } else if self.state().glass_reaches.load(SeqCst) {
            glass::reach_in(handle);
        }
    }

    /// The second way to the glass, if the first one has brought none.
    pub fn reach_into_main(&self) {
        if let Some((_, handle)) = self.window(MAIN) {
            glass::reach_in(handle);
        }
    }

    /// What can be seen behind the main window. Nothing if it is not there.
    pub fn behind_main(&self) -> Option<Behind> {
        let (_, handle) = self.window(MAIN)?;
        Some(glass::look(handle, win::screen_of(handle).map_or(1.0, |screen| screen.scale)))
    }

    pub fn main_handle(&self) -> Option<isize> {
        self.window(MAIN).map(|(_, handle)| handle.0 as isize)
    }

    /// Opens the main window, or brings it to the front. It is made anew each time, because a hidden one would cost memory
    /// (13.10).
    pub fn open_main(&self) {
        self.on_main_thread(|surfaces| surfaces.close_quick_bar("main"));
        if let Some((window, _)) = self.window(MAIN) {
            let _ = window.unminimize();
            win::may_come_to_the_front();
            let _ = window.set_focus();
            return;
        }
        if self.main_is_coming.swap(true, SeqCst) {
            return;
        }
        let app = self.app.clone();
        // On the main thread, making a window can wait for itself, so it happens elsewhere.
        spawn(async move {
            let state = app.state::<App>();
            if state.surfaces.create_main().is_err() {
                state.log.event("window.main_failed");
            }
            state.surfaces.main_is_coming.store(false, SeqCst);
        });
    }

    fn create_main(&self) -> tauri::Result<()> {
        let saved = self.state().settings.get(MAIN).and_then(|text| text.parse().ok());
        let place = place::main_window(saved, &win::screens());
        let window = WebviewWindowBuilder::new(&self.app, MAIN, WebviewUrl::App("main.html".into()))
            .title(SHORT_NAME)
            .inner_size(1120.0, 720.0)
            .center()
            .visible(false)
            .decorations(false)
            .theme(Some(Theme::Dark))
            .browser_accelerator_keys(false);
        // Where Windows can draw glass, the window has no picture of its own, and its page is all that one sees (`glass.rs`). Elsewhere it
        // has the colour of the page, because it would be white until the page is there.
        let window = if win::needs_no_picture_of_its_own() {
            window.transparent(true).no_redirection_bitmap(true)
        } else {
            window.background_color(Color(12, 31, 26, 255))
        };
        let window = window.build()?;
        self.has_glass.store(false, SeqCst);
        self.on_main_thread(|surfaces| {
            if let Some((_, handle)) = surfaces.window(MAIN) {
                glass::round(handle);
            }
            surfaces.dress_main();
        });
        if let Some(place::Main { window: at, at_least }) = place {
            let size = |width, height| PhysicalSize::<i32>::new(width, height);
            let _ = window.set_min_size(Some(size(at_least.0, at_least.1)));
            // Twice, because the size can change when the window comes to a screen with another scale.
            for _ in 0..2 {
                let _ = window.set_position(PhysicalPosition::new(at.left, at.top));
                let _ = window.set_size(size(at.width(), at.height()));
            }
        }
        let app = self.app.clone();
        window.on_window_event(move |event| match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => app.state::<App>().surfaces.main_has_changed(),
            WindowEvent::CloseRequested { .. } => {
                app.state::<App>().surfaces.save_main_place();
                app.state::<App>().main_closes_by_hand();
            }
            _ => {}
        });
        self.watch_the_browser(&window);
        self.main_sleeps.store(false, SeqCst);
        window.show()?;
        win::may_come_to_the_front();
        window.set_focus()
    }

    fn main_has_changed(&self) {
        let Some((window, _)) = self.window(MAIN) else { return };
        let minimised = window.is_minimized().unwrap_or(false);
        // The page does not notice that nobody sees it any more, and would go on drawing (13.10).
        if self.main_sleeps.swap(minimised, SeqCst) != minimised {
            let _ = if minimised { window.as_ref().hide() } else { window.as_ref().show() };
        }
        if !minimised
            && !window.is_maximized().unwrap_or(true)
            && let Some(place) = restorable(&window)
        {
            *self.main_place.lock().expect("no other thread has failed here") = Some(place);
        }
    }

    fn save_main_place(&self) {
        if let Some(place) = self.main_place.lock().expect("no other thread has failed here").take() {
            self.state().settings.set(MAIN, &place.to_string());
        }
    }

    pub fn close_main(&self) {
        if let Some((window, _)) = self.window(MAIN) {
            self.save_main_place();
            let _ = window.destroy();
        }
    }

    pub fn minimise_main(&self) {
        if let Some((window, _)) = self.window(MAIN) {
            let _ = window.minimize();
        }
    }

    pub fn maximise_main(&self) {
        if let Some((window, _)) = self.window(MAIN) {
            let _ = if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() };
        }
    }
}
