//! The windows: the floating orb, the bubble beside it, the quick bar and the main window (spec 13.1, 13.2).
//!
//! The small ones never take the focus by themselves. Tauri's own `show()` would, so they are shown and hidden through `win`,
//! and Tauri is never told about it. For the same reason nothing about them is changed through Tauri later.

use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering::SeqCst},
    },
    time::Duration,
};

use beckon_core::place::{self, BAR, ORB, ORB_EDGE, Rect};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
    async_runtime::spawn,
    window::{Effect, EffectsBuilder},
};
use windows::Win32::Foundation::HWND;

use crate::{
    app::{App, AppEvent},
    win::{self, Shape},
};

const ORB_WINDOW: &str = "orb";
const NUDGE: &str = "nudge";
pub const QUICK_BAR: &str = "quick-bar";
pub const MAIN: &str = "main";

pub struct Surfaces {
    app: AppHandle,
    bar_is_open: AtomicBool,
    /// Who had the focus before the quick bar. To anybody but Windows, a window is only a number.
    before: AtomicIsize,
    main_is_coming: AtomicBool,
    /// Whether the user is moving the orb, and how often it has moved.
    dragging: AtomicBool,
    moves: AtomicU32,
    /// Where the main window stood when it was last seen at its normal size.
    main_place: Mutex<Option<Rect>>,
}

fn rect_of(window: &WebviewWindow) -> Option<Rect> {
    let (PhysicalPosition { x, y }, PhysicalSize { width, height }) =
        (window.outer_position().ok()?, window.outer_size().ok()?);
    Some(Rect { left: x, top: y, right: x + i32::try_from(width).ok()?, bottom: y + i32::try_from(height).ok()? })
}

impl Surfaces {
    pub fn new(app: &AppHandle) -> Self {
        Self {
            app: app.clone(),
            bar_is_open: AtomicBool::new(false),
            before: AtomicIsize::new(0),
            main_is_coming: AtomicBool::new(false),
            dragging: AtomicBool::new(false),
            moves: AtomicU32::new(0),
            main_place: Mutex::new(None),
        }
    }

    fn window(&self, label: &str) -> Option<(WebviewWindow, HWND)> {
        let window = self.app.get_webview_window(label)?;
        let handle = window.hwnd().ok()?;
        Some((window, handle))
    }

    fn state(&self) -> tauri::State<'_, App> {
        self.app.state::<App>()
    }

    /// Does something with a window on the main thread, where all windows live.
    fn on_main_thread(&self, work: impl FnOnce(&Self) + Send + 'static) {
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || work(&app.state::<App>().surfaces));
    }

    /// Makes one of the small windows. It cannot be seen until it is put in its place.
    fn create(&self, label: &str, title: &str, focusable: bool) -> tauri::Result<WebviewWindow> {
        let window = WebviewWindowBuilder::new(&self.app, label, WebviewUrl::App(format!("{label}.html").into()))
            .title(title)
            .inner_size(92.0, 92.0)
            .position(-32_000.0, -32_000.0)
            .decorations(false)
            .transparent(true)
            .no_redirection_bitmap(true)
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
            win::leave_out_of_alt_tab(handle);
        }
        Ok(window)
    }

    /// Makes the orb and the quick bar. The bar is made in advance, because it has to be there within 100 ms (8.8). Never
    /// to be called on the main thread, where making a window can wait for itself.
    pub fn create_small(&self) -> tauri::Result<()> {
        if self.window(ORB_WINDOW).is_none() {
            let orb = self.create(ORB_WINDOW, "Beckon", false)?;
            self.on_main_thread(Self::place_orb);
            let app = self.app.clone();
            orb.on_window_event(move |event| {
                if matches!(event, WindowEvent::Moved(_)) {
                    app.state::<App>().surfaces.orb_has_moved();
                }
            });
        }
        if self.window(QUICK_BAR).is_none() {
            let bar = self.create(QUICK_BAR, "Beckon quick bar", true)?;
            self.on_main_thread(Self::hide_bar);
            let app = self.app.clone();
            bar.on_window_event(move |event| {
                // A click anywhere else closes the bar (13.2).
                if matches!(event, WindowEvent::Focused(false)) {
                    app.state::<App>().surfaces.close_quick_bar();
                }
            });
        }
        Ok(())
    }

    /// Takes the small windows away, because nobody is signed in any more.
    pub fn remove_small(&self) {
        self.bar_is_open.store(false, SeqCst);
        for label in [ORB_WINDOW, QUICK_BAR, NUDGE] {
            if let Some((window, _)) = self.window(label) {
                let _ = window.destroy();
            }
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
            win::put(handle, place, f64::from(place.width()) / (ORB + 2.0 * ORB_EDGE), Shape::Circle);
        }
    }

    /// Lets the orb follow the mouse until the button is released.
    pub fn drag_orb(&self) {
        if let Some((window, _)) = self.window(ORB_WINDOW) {
            self.dragging.store(true, SeqCst);
            let _ = window.start_dragging();
        }
    }

    /// The new place is saved as soon as the orb stands still. Only the user's own dragging counts, and not when the app or
    /// Windows moves it.
    fn orb_has_moved(&self) {
        if !self.dragging.load(SeqCst) {
            return;
        }
        let move_number = self.moves.fetch_add(1, SeqCst) + 1;
        let app = self.app.clone();
        spawn(async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            let state = app.state::<App>();
            if state.surfaces.moves.load(SeqCst) == move_number {
                state.surfaces.on_main_thread(|surfaces| {
                    if let Some(place) = surfaces.window(ORB_WINDOW).and_then(|(window, _)| rect_of(&window)) {
                        surfaces.dragging.store(false, SeqCst);
                        surfaces.state().settings.set(&Self::orb_key(), &place.to_string());
                        // On a screen with another scale, it needs another size.
                        surfaces.place_orb();
                    }
                });
            }
        });
    }

    // The bubble beside the orb.

    pub fn create_nudge(&self) -> tauri::Result<()> {
        if self.window(NUDGE).is_none() {
            self.create(NUDGE, "Beckon", false)?;
        }
        Ok(())
    }

    /// The page says how large its words are, and then the bubble appears.
    pub fn size_nudge(&self, width: f64, height: f64) {
        let (Some((_, bubble)), Some((orb, _))) = (self.window(NUDGE), self.window(ORB_WINDOW)) else { return };
        let (Some(orb), screens) = (rect_of(&orb), win::screens()) else { return };
        let size = (width.clamp(20.0, 600.0), height.clamp(20.0, 200.0));
        if let Some(place) = place::bubble(orb, &screens, size) {
            win::put(bubble, place, f64::from(place.height()) / size.1, Shape::Bubble);
        }
    }

    pub fn remove_nudge(&self) {
        if let Some((window, _)) = self.window(NUDGE) {
            let _ = window.destroy();
        }
    }

    // The quick bar.

    /// Opens the quick bar on the screen with the mouse, and lets the user type at once.
    pub fn open_quick_bar(&self) {
        let Some((window, handle)) = self.window(QUICK_BAR) else { return };
        if !self.bar_is_open.swap(true, SeqCst) {
            self.before.store(win::foreground().0 as isize, SeqCst);
            let longest_answer = win::screen_with_the_mouse().map_or(320.0, |(screen, pointer_y)| {
                let bar = place::quick_bar(&screen, pointer_y, BAR);
                win::put(handle, bar.window, screen.scale, Shape::Bar);
                bar.longest_answer
            });
            let _ = window.as_ref().show();
            win::show(handle);
            self.state().tell(QUICK_BAR, AppEvent::Opened { longest_answer });
        }
        let _ = window.set_focus();
    }

    /// The page says how high the bar and the answer are together. The bar itself stays where it is.
    pub fn size_quick_bar(&self, height: f64) {
        let Some((window, handle)) = self.window(QUICK_BAR) else { return };
        let (Some(now), Ok(scale)) = (rect_of(&window), window.scale_factor()) else { return };
        #[expect(clippy::cast_possible_truncation, reason = "a window has a few hundred pixels")]
        let height = (height.clamp(BAR, 2_000.0) * scale).round() as i32;
        if self.bar_is_open.load(SeqCst) {
            win::put(handle, Rect { bottom: now.top + height, ..now }, scale, Shape::Bar);
        }
    }

    pub fn close_quick_bar(&self) {
        if !self.bar_is_open.swap(false, SeqCst) {
            return;
        }
        let Some((_, handle)) = self.window(QUICK_BAR) else { return };
        let had_the_focus = win::foreground() == handle;
        self.hide_bar();
        if had_the_focus {
            win::give_back(HWND(self.before.load(SeqCst) as *mut _));
        }
        self.state().tell(QUICK_BAR, AppEvent::Closed);
    }

    /// Hides the window, and lets the page in it sleep (13.10).
    fn hide_bar(&self) {
        if let Some((window, handle)) = self.window(QUICK_BAR) {
            win::hide(handle);
            let _ = window.as_ref().hide();
        }
    }

    // The main window.

    /// Opens the main window, or brings it to the front. It is made anew each time, because a hidden one would cost memory
    /// (13.10).
    pub fn open_main(&self) {
        self.on_main_thread(Self::close_quick_bar);
        if let Some((window, _)) = self.window(MAIN) {
            let _ = window.unminimize();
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
            .title("Beckon")
            .inner_size(1120.0, 720.0)
            .center()
            .visible(false)
            .decorations(false)
            // The glass of Windows follows the colours of the window, and the design is dark.
            .theme(Some(Theme::Dark))
            .transparent(true)
            .effects(EffectsBuilder::new().effect(Effect::Acrylic).build())
            .browser_accelerator_keys(false)
            .build()?;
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
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => app.state::<App>().surfaces.note_main_place(),
            WindowEvent::CloseRequested { .. } => app.state::<App>().surfaces.save_main_place(),
            _ => {}
        });
        window.show()?;
        window.set_focus()
    }

    fn note_main_place(&self) {
        let Some((window, _)) = self.window(MAIN) else { return };
        let normal = !window.is_maximized().unwrap_or(true) && !window.is_minimized().unwrap_or(true);
        if normal && let Some(place) = rect_of(&window) {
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
