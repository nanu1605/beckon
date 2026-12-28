//! The coloured edge of a screen while the assistant looks at it, and the short light over it for a screenshot (15.7).
//!
//! Everything is a plain layered window that Windows itself mixes in. Nothing is drawn again while it stands still. Clicks go
//! through, and nothing here ever gets the focus. All of it lives on a thread of its own, which answers Windows for it.

use std::{
    mem::size_of,
    ptr::{null_mut, without_provenance_mut},
    slice,
    sync::mpsc::{Receiver, Sender, TryRecvError, channel, sync_channel},
    thread,
    time::{Duration, Instant},
};

use beckon_core::place::Rect;
use windows::{
    Win32::{
        Foundation::{
            COLORREF, ERROR_INVALID_WINDOW_HANDLE, ERROR_TIMEOUT, HANDLE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM,
        },
        Graphics::Gdi::{
            AC_SRC_ALPHA, AC_SRC_OVER, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, CreateCompatibleDC,
            CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetStockObject, HBITMAP, HBRUSH, HDC, HGDIOBJ,
            SelectObject, UpdateWindow, WHITE_BRUSH,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DestroyWindow, FindWindowExW, HWND_TOPMOST, IsWindowVisible, LWA_ALPHA,
            RegisterClassW, RemovePropW, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SetLayeredWindowAttributes, SetPropW, SetWindowPos, ShowWindow, ULW_ALPHA, UpdateLayeredWindow, WNDCLASSW,
            WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
        },
    },
    core::{PCWSTR, Result, w},
};

use super::view::Screen;
use crate::{
    pictures::{paint, strips},
    shell::{answer_for, number},
};

/// With a number, so that no window of another program has the same.
const CLASS: PCWSTR = w!("ScreenEdge.7d0c3a56");
/// With this, Windows does not take a pane over a whole screen for a film or a game. The taskbar would go, and notifications wait.
const NO_FILM: PCWSTR = w!("NonRudeHWND");
/// At 100%: a line of the accent colour, and the soft light inside of it.
const LINE: f64 = 3.0;
const SOFT: f64 = 28.0;
/// How long the glow and the light stay for a screenshot.
const GLOW_LASTS: Duration = Duration::from_millis(600);
const LIGHT_LASTS: Duration = Duration::from_millis(250);
/// How long the glow takes to go.
const GOES: Duration = Duration::from_millis(200);
/// How strong the light is at first, of 255. All of it would hurt in a dark room.
const LIGHT: f64 = 153.0;
const STEP: Duration = Duration::from_millis(10);
/// How long Windows may take to show everything.
const PATIENCE: Duration = Duration::from_secs(1);

/// The glow around some screens. It goes when this is dropped, however that happens.
pub struct Glow {
    _stays: Sender<()>,
}

impl Glow {
    /// Returns when everybody can see it. If the user wants nothing to move, it goes without fading.
    pub fn new(screens: Vec<Screen>, colour: [u8; 3], calm: bool) -> Result<Self> {
        let (stays, end) = channel();
        show(screens, colour, calm, Some(end))?;
        Ok(Self { _stays: stays })
    }
}

/// The sign for a screenshot, which goes by itself: a light over the screens, and the glow, which stays a little longer. If the
/// user wants nothing to move, there is only the glow, without fading. Returns when everybody can see it.
pub fn flash(screens: Vec<Screen>, colour: [u8; 3], calm: bool) -> Result<()> {
    show(screens, colour, calm, None)
}

/// What still stands there from the picture before, so that it does not get into the next one.
pub fn panes() -> Vec<isize> {
    let (mut all, mut last) = (Vec::new(), None);
    // SAFETY: the name lives as long as the app, and Windows checks the handle itself.
    while let Ok(pane) = unsafe { FindWindowExW(None, last, CLASS, None) } {
        all.push(number(pane));
        last = Some(pane);
    }
    all
}

/// `end` tells when the glow has to go. Without it, that is after a moment.
fn show(screens: Vec<Screen>, colour: [u8; 3], calm: bool, end: Option<Receiver<()>>) -> Result<()> {
    let (tell, hear) = sync_channel(1);
    thread::Builder::new().name("glow".to_owned()).spawn(move || {
        let lit = if end.is_none() && !calm { screens.as_slice() } else { &[] };
        let glow: Result<Vec<Pane>> = screens.iter().flat_map(|screen| edge(screen, colour)).collect();
        let panes = glow.and_then(|glow| Ok((glow, lit.iter().map(Pane::light).collect::<Result<Vec<_>>>()?)));
        match panes {
            // If nobody waits any more, the picture was thrown away, and everything goes at once.
            Ok((glow, light)) if tell.send(Ok(())).is_ok() => stand(&glow, light, calm, end.as_ref()),
            Ok(_) => {}
            Err(error) => {
                let _ = tell.send(Err(error.code()));
            }
        }
    })?;
    Ok(hear.recv_timeout(PATIENCE).map_err(|_| ERROR_TIMEOUT)??)
}

/// The four strips around a screen.
fn edge(screen: &Screen, colour: [u8; 3]) -> [Result<Pane>; 4] {
    #[expect(clippy::cast_possible_truncation, reason = "a few points")]
    let points = |size: f64| (size * screen.scale).round() as i32;
    let (line, soft) = (points(LINE), points(SOFT));
    let size = (screen.edges.width(), screen.edges.height());
    strips(size.0, size.1, line + soft)
        .map(|strip| Pane::strip(screen.edges, strip, &paint(size, strip, line, soft, colour)))
}

/// Lets everything stand until its end.
fn stand(glow: &[Pane], light: Vec<Pane>, calm: bool, end: Option<&Receiver<()>>) {
    match end {
        // Nobody ever sends anything. It is over when the other side is gone.
        Some(end) => {
            while end.try_recv() == Err(TryRecvError::Empty) {
                answer_for(STEP);
            }
        }
        None => {
            fade(&light, LIGHT, LIGHT_LASTS);
            drop(light);
            answer_for(GLOW_LASTS - LIGHT_LASTS - if calm { Duration::ZERO } else { GOES });
        }
    }
    if !calm {
        fade(glow, 255.0, GOES);
    }
}

fn fade(panes: &[Pane], from: f64, lasts: Duration) {
    let start = Instant::now();
    while start.elapsed() < lasts {
        let left_over = 1.0 - start.elapsed().as_secs_f64() / lasts.as_secs_f64();
        for pane in panes {
            // At worst, it goes in one step.
            let _ = pane.strength(from * left_over.max(0.0).powi(2));
        }
        answer_for(STEP);
    }
}

/// A window that one can only see. It is gone when this is dropped.
struct Pane {
    window: HWND,
    /// What a strip shows. The light is only white.
    drawn: Option<Drawn>,
}

impl Drop for Pane {
    fn drop(&mut self) {
        // SAFETY: the window was made on this thread.
        unsafe {
            let _ = RemovePropW(self.window, NO_FILM);
            let _ = DestroyWindow(self.window);
        }
    }
}

unsafe extern "system" fn answer(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: Windows gets back exactly what it has sent.
    unsafe { DefWindowProcW(window, message, w, l) }
}

impl Pane {
    /// Nobody sees it yet.
    fn new(place: Rect) -> Result<Self> {
        let style = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
        // SAFETY: the function above has the form that Windows wants, and all texts live as long as the app.
        unsafe {
            let app = GetModuleHandleW(None)?.into();
            let class = WNDCLASSW {
                lpfnWndProc: Some(answer),
                hInstance: app,
                hbrBackground: HBRUSH(GetStockObject(WHITE_BRUSH).0),
                lpszClassName: CLASS,
                ..Default::default()
            };
            // The second time, Windows only says that the class is there already.
            RegisterClassW(&raw const class);
            let window = CreateWindowExW(
                style,
                CLASS,
                w!(""),
                WS_POPUP,
                place.left,
                place.top,
                place.width(),
                place.height(),
                None,
                None,
                Some(app),
                None,
            )?;
            let pane = Self { window, drawn: None };
            SetPropW(window, NO_FILM, Some(HANDLE(without_provenance_mut(1))))?;
            Ok(pane)
        }
    }

    /// `place` is counted from the corner of the screen.
    fn strip(screen: Rect, place: Rect, points: &[u32]) -> Result<Self> {
        let mut pane = Self::new(Rect {
            left: screen.left + place.left,
            top: screen.top + place.top,
            right: screen.left + place.right,
            bottom: screen.top + place.bottom,
        })?;
        pane.drawn = Some(Drawn::new(place.width(), place.height(), points)?);
        pane.strength(255.0)?;
        pane.show()?;
        Ok(pane)
    }

    fn light(screen: &Screen) -> Result<Self> {
        let pane = Self::new(screen.edges)?;
        pane.strength(0.0)?;
        pane.show()?;
        // SAFETY: the window belongs to this thread. Windows fills it with the white brush of its class now, before one sees it.
        let _ = unsafe { UpdateWindow(pane.window) };
        pane.strength(LIGHT)?;
        Ok(pane)
    }

    /// From 0, not to be seen, to 255. An error means that the user does not see it.
    fn strength(&self, strength: f64) -> Result<()> {
        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "between 0 and 255")]
        let strength = strength as u8;
        let Some(Drawn { memory, size, .. }) = &self.drawn else {
            // SAFETY: the window belongs to this thread.
            return unsafe { SetLayeredWindowAttributes(self.window, COLORREF(0), strength, LWA_ALPHA) };
        };
        #[expect(clippy::cast_possible_truncation, reason = "both are 0 or 1")]
        let (over, by_point) = (AC_SRC_OVER as u8, AC_SRC_ALPHA as u8);
        let how = BLENDFUNCTION { BlendOp: over, BlendFlags: 0, SourceConstantAlpha: strength, AlphaFormat: by_point };
        let corner = POINT::default();
        let (size, corner, how) = (Some(&raw const *size), Some(&raw const corner), Some(&raw const how));
        // SAFETY: Windows reads everything during the call. It wants the picture again each time.
        unsafe {
            UpdateLayeredWindow(self.window, None, None, size, Some(*memory), corner, COLORREF(0), how, ULW_ALPHA)
        }
    }

    /// Above everything else, and without the focus.
    fn show(&self) -> Result<()> {
        // SAFETY: the window belongs to this thread.
        unsafe {
            let _ = ShowWindow(self.window, SW_SHOWNOACTIVATE);
            SetWindowPos(self.window, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)?;
            if IsWindowVisible(self.window).as_bool() { Ok(()) } else { Err(ERROR_INVALID_WINDOW_HANDLE.into()) }
        }
    }
}

/// The picture of a strip, with the thickness for each point.
struct Drawn {
    memory: HDC,
    bitmap: HBITMAP,
    before: HGDIOBJ,
    size: SIZE,
}

impl Drawn {
    fn new(width: i32, height: i32, points: &[u32]) -> Result<Self> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: u32::try_from(size_of::<BITMAPINFOHEADER>()).unwrap_or_default(),
                biWidth: width,
                // Below zero means from the top down.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut there = null_mut();
        // SAFETY: the bitmap has one number for each point, as `points` does. Both things that are made here are freed below.
        unsafe {
            let bitmap = CreateDIBSection(None, &raw const info, DIB_RGB_COLORS, &raw mut there, None, 0)?;
            slice::from_raw_parts_mut(there.cast::<u32>(), points.len()).copy_from_slice(points);
            let memory = CreateCompatibleDC(None);
            let before = SelectObject(memory, bitmap.into());
            Ok(Self { memory, bitmap, before, size: SIZE { cx: width, cy: height } })
        }
    }
}

impl Drop for Drawn {
    fn drop(&mut self) {
        // SAFETY: both were made for this alone. A bitmap can only go when it is not selected any more.
        unsafe {
            SelectObject(self.memory, self.before);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.memory);
        }
    }
}
