//! Takes a picture of a part of the desktop, without our own windows in it.
//!
//! Windows 11 has Windows.Graphics.Capture without a yellow border and with the right colours of HDR screens. Windows 10 always
//! draws the border, so there the older GDI does it. GDI is also the way out if the newer way fails or does not answer.
//!
//! A window is cut out of the picture of its screen. The newer way could take it alone, but then its menus and questions would be
//! missing, because they are windows of their own.

use std::{
    mem::size_of,
    ptr::null_mut,
    slice,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc::channel,
    },
    thread::sleep,
    time::{Duration, Instant},
};

use beckon_core::place::Rect;
use windows::{
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::{
            Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureAccess, GraphicsCaptureAccessKind,
            GraphicsCaptureItem, GraphicsCaptureSession,
        },
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
    },
    Win32::{
        Devices::Display::{
            DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
            DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_SDR_WHITE_LEVEL, DISPLAYCONFIG_SOURCE_DEVICE_NAME,
            DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QDC_ONLY_ACTIVE_PATHS, QueryDisplayConfig,
        },
        Foundation::{ERROR_TIMEOUT, HMODULE},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::{
                D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ, D3D11_MAPPED_SUBRESOURCE,
                D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING, D3D11CreateDevice, ID3D11Device,
                ID3D11Multithread, ID3D11Texture2D,
            },
            Dwm::{DWMWA_CLOAK, DwmFlush, DwmSetWindowAttribute},
            Dxgi::{
                Common::DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020, CreateDXGIFactory1, DXGI_OUTPUT_DESC1, IDXGIDevice,
                IDXGIFactory1, IDXGIOutput6,
            },
            Gdi::{
                BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS,
                DeleteDC, DeleteObject, GdiFlush, GetDC, HMONITOR, ReleaseDC, SRCCOPY, SelectObject,
            },
        },
        System::WinRT::{
            Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
            Graphics::Capture::IGraphicsCaptureItemInterop,
        },
        UI::WindowsAndMessaging::{IsIconic, IsWindow, IsWindowVisible},
    },
    core::{BOOL, Error, Interface, Result, factory},
};

use super::view::Screen;
use crate::{
    pictures::{Picture, from_bright, table_for_bright},
    shell::{handle, is_denied, with_com},
};

/// How long each way may take. The first picture of the newer one can be late, but nobody waits longer than this for an answer.
const PATIENCE: Duration = Duration::from_millis(1_500);
/// So much earlier, the newer way gives up by itself. If both waited equally long, it could bring our windows back just when the
/// older way takes its picture.
const TO_CLEAR_UP: Duration = Duration::from_millis(200);
/// Two pictures of a screen that shows 60 in a second.
const TWO_PICTURES: Duration = Duration::from_millis(34);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    /// The user or their company does not let apps take pictures of the screen.
    SwitchedOff,
    Silent,
    Other,
}

type Taken<T> = std::result::Result<T, Problem>;

/// Only for the pictures of the newer way, because there it is Windows that says so.
impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        if is_denied(&error) { Self::SwitchedOff } else { Self::Other }
    }
}

/// Takes the picture. `screens` are those of which something is in the area, and `ours` all windows of this app.
pub fn take(area: Rect, screens: &[Screen], mut ours: Vec<isize>) -> Taken<Picture> {
    ours.extend(super::glow::panes());
    if let Some(turn) = Turn::take() {
        let (until, screens, hidden) = (Instant::now() + PATIENCE - TO_CLEAR_UP, screens.to_vec(), ours.clone());
        let taken = with_com(PATIENCE, move || {
            let _turn = turn;
            the_newer_way(area, &screens, &hidden, until)
        });
        match taken {
            Some(Ok(picture)) => return Ok(picture),
            // The older way would go around the switch.
            Some(Err(Problem::SwitchedOff)) => return Err(Problem::SwitchedOff),
            Some(Err(_)) => {}
            None => bring_back(&ours),
        }
    }
    let hidden = ours.clone();
    with_com(PATIENCE, move || the_older_way(area, &hidden)).unwrap_or_else(|| {
        bring_back(&ours);
        Err(Problem::Silent)
    })
}

/// Only one thread at a time tries the newer way. Where that waits for ever, as it was seen on some builds, nobody tries it again.
struct Turn;

static TAKEN: AtomicBool = AtomicBool::new(false);

impl Turn {
    fn take() -> Option<Self> {
        (!TAKEN.swap(true, SeqCst)).then_some(Self)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        TAKEN.store(false, SeqCst);
    }
}

/// A thread that hangs may have taken them out of sight.
fn bring_back(ours: &[isize]) {
    for window in ours {
        let _ = cloak(*window, false);
    }
}

fn length(points: i32) -> u32 {
    u32::try_from(points).unwrap_or(0)
}

// Our own windows

/// Takes windows out of sight for a moment. Hiding them would take the focus from the quick bar, which would then close. They come
/// back when this is dropped.
struct OutOfSight(Vec<isize>);

impl OutOfSight {
    /// Fails if one of them would still be seen.
    fn new(windows: &[isize]) -> Taken<Self> {
        let seen = |window: &isize| {
            let window = handle(*window);
            // SAFETY: Windows checks the handle itself.
            unsafe { IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() }
        };
        let hidden = Self(windows.iter().copied().filter(seen).collect());
        for window in &hidden.0 {
            // SAFETY: as above. One that is gone meanwhile is no problem.
            if cloak(*window, true).is_err() && unsafe { IsWindow(Some(handle(*window))) }.as_bool() {
                return Err(Problem::Other);
            }
        }
        if !hidden.0.is_empty() {
            let since = Instant::now();
            // The next picture of the desktop is the first without them.
            for _ in 0..2 {
                // SAFETY: it only waits.
                let _ = unsafe { DwmFlush() };
            }
            // That was for one screen. Another one can be slower.
            sleep(TWO_PICTURES.saturating_sub(since.elapsed()));
        }
        Ok(hidden)
    }
}

impl Drop for OutOfSight {
    fn drop(&mut self) {
        bring_back(&self.0);
    }
}

fn cloak(window: isize, yes: bool) -> Result<()> {
    let (value, size) = (BOOL::from(yes), u32::try_from(size_of::<BOOL>()).unwrap_or_default());
    // SAFETY: Windows reads the value during the call, and checks the handle itself.
    unsafe { DwmSetWindowAttribute(handle(window), DWMWA_CLOAK, (&raw const value).cast(), size) }
}

// Windows.Graphics.Capture

fn the_newer_way(area: Rect, screens: &[Screen], ours: &[isize], until: Instant) -> Taken<Picture> {
    // An error in here says nothing about what the user allows, also if it is "access denied": the border has a switch of its own.
    let card = prepare().map_err(|_| Problem::Other)?;
    let ready: Vec<Ready> = screens.iter().map(|screen| Ready::new(&card, screen)).collect::<Result<_>>()?;
    if Instant::now() >= until {
        // Too late for a picture in time. From here on, the user would see something.
        return Err(Problem::Silent);
    }
    let hidden = OutOfSight::new(ours)?;
    let frames: Vec<_> = ready.iter().map(|ready| ready.first(until)).collect::<Result<_>>()?;
    drop(hidden);
    let mut whole = Picture::empty(length(area.width()), length(area.height()));
    for ((screen, ready), frame) in screens.iter().zip(&ready).zip(&frames) {
        whole.lay(&read(&card, frame, ready.white)?, screen.edges.left - area.left, screen.edges.top - area.top);
    }
    Ok(whole)
}

/// What comes before the pictures. Fails where there is no newer way.
fn prepare() -> Result<ID3D11Device> {
    if !GraphicsCaptureSession::IsSupported()? {
        return Err(Error::empty());
    }
    // Before this, the yellow border stays. Desktop apps get it without a question. Windows 10 does not know it, so there this
    // ends here.
    GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)?.join()?;
    graphics_card()
}

/// Made for one picture and dropped again, because the driver of a graphics card can take up a lot of memory.
fn graphics_card() -> Result<ID3D11Device> {
    let make = |kind| {
        let mut card = None;
        let (flags, place) = (D3D11_CREATE_DEVICE_BGRA_SUPPORT, Some(&raw mut card));
        // SAFETY: Windows writes only into `card`.
        unsafe { D3D11CreateDevice(None, kind, HMODULE::default(), flags, None, D3D11_SDK_VERSION, place, None, None) }
            .and_then(|()| card.ok_or_else(Error::empty))
    };
    let card: ID3D11Device = make(D3D_DRIVER_TYPE_HARDWARE).or_else(|_| make(D3D_DRIVER_TYPE_WARP))?;
    // SAFETY: the objects are alive. Windows uses the card on threads of its own at the same time.
    let _ = unsafe { card.GetImmediateContext()?.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true) };
    Ok(card)
}

/// Everything that is needed for the picture of one screen. It takes a moment to make, while our windows can still be seen.
struct Ready {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    /// How bright white is, if the screen shows HDR now.
    white: Option<f32>,
}

impl Ready {
    fn new(card: &ID3D11Device, screen: &Screen) -> Result<Self> {
        let monitor = HMONITOR(screen.handle as *mut _);
        // Never keep this object for the next picture: that made Windows 11 22H2 hang.
        // SAFETY: Windows checks the handle itself, and the objects are alive.
        let (item, device) = unsafe {
            let item: GraphicsCaptureItem =
                factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?.CreateForMonitor(monitor)?;
            (item, CreateDirect3D11DeviceFromDXGIDevice(&card.cast::<IDXGIDevice>()?)?.cast::<IDirect3DDevice>()?)
        };
        let white = white_of(monitor);
        let format = if white.is_some() {
            DirectXPixelFormat::R16G16B16A16Float
        } else {
            DirectXPixelFormat::B8G8R8A8UIntNormalized
        };
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, format, 1, item.Size()?)?;
        // This is where access is denied if screenshots are switched off.
        let session = pool.CreateCaptureSession(&item)?;
        // Without these, the picture is no worse: the pointer would be in it, and a yellow border around the screen.
        let _ = (session.SetIsCursorCaptureEnabled(false), session.SetIsBorderRequired(false));
        Ok(Self { pool, session, white })
    }

    fn first(&self, until: Instant) -> Result<Direct3D11CaptureFrame> {
        let (tell, wait) = channel();
        self.pool.FrameArrived(&TypedEventHandler::new(move |_, _| {
            let _ = tell.send(());
            Ok(())
        }))?;
        self.session.StartCapture()?;
        while wait.recv_timeout(until.saturating_duration_since(Instant::now())).is_ok() {
            if let Ok(frame) = self.pool.TryGetNextFrame() {
                return Ok(frame);
            }
        }
        Err(ERROR_TIMEOUT.into())
    }
}

impl Drop for Ready {
    fn drop(&mut self) {
        let _ = (self.session.Close(), self.pool.Close());
    }
}

/// Fetches a picture from the graphics card. `white` is how bright white is on a screen that shows HDR.
fn read(card: &ID3D11Device, frame: &Direct3D11CaptureFrame, white: Option<f32>) -> Result<Picture> {
    let (mut about, mut copy, mut there) = (D3D11_TEXTURE2D_DESC::default(), None, D3D11_MAPPED_SUBRESOURCE::default());
    // SAFETY: all objects are alive. The memory is read between Map and Unmap, line by line, and each line has at least the bytes
    // that the width of the texture needs: four for each point, or eight on a screen that shows HDR.
    unsafe {
        let texture: ID3D11Texture2D = frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()?;
        texture.GetDesc(&raw mut about);
        about.Usage = D3D11_USAGE_STAGING;
        about.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0.cast_unsigned();
        (about.BindFlags, about.MiscFlags) = (0, 0);
        card.CreateTexture2D(&raw const about, None, Some(&raw mut copy))?;
        let (copy, context) = (copy.ok_or_else(Error::empty)?, card.GetImmediateContext()?);
        context.CopyResource(&copy, &texture);
        context.Map(&copy, 0, D3D11_MAP_READ, 0, Some(&raw mut there))?;
        let numbers = about.Width as usize * 4;
        let mut points = Vec::with_capacity(numbers * about.Height as usize);
        let table = white.map(table_for_bright);
        for line in 0..about.Height as usize {
            let start = there.pData.cast::<u8>().add(line * there.RowPitch as usize);
            match &table {
                None => points.extend_from_slice(slice::from_raw_parts(start, numbers)),
                Some(table) => points.extend(from_bright(slice::from_raw_parts(start.cast(), numbers), table)),
            }
        }
        context.Unmap(&copy, 0);
        Ok(Picture { width: about.Width, height: about.Height, points })
    }
}

/// How bright white is on a screen that shows HDR now, where 1 is 80 nits. Nothing for a normal screen.
fn white_of(screen: HMONITOR) -> Option<f32> {
    let about = about(screen).filter(|about| about.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020)?;
    // Windows sets it to 200 nits at first.
    const USUAL: f32 = 2.5;
    let (mut paths, mut modes) = (0, 0);
    // SAFETY: Windows writes no more entries than there is room for, and each request says how large it is.
    unsafe {
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &raw mut paths, &raw mut modes).is_err() {
            return Some(USUAL);
        }
        let (mut all, mut other) = (vec![Default::default(); paths as usize], vec![Default::default(); modes as usize]);
        let (to, beside) = (all.as_mut_ptr(), other.as_mut_ptr());
        if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &raw mut paths, to, &raw mut modes, beside, None).is_err() {
            return Some(USUAL);
        }
        for path in all.iter().take(paths as usize) {
            let mut name = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
                header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                    r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                    size: u32::try_from(size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>()).unwrap_or_default(),
                    adapterId: path.sourceInfo.adapterId,
                    id: path.sourceInfo.id,
                },
                ..Default::default()
            };
            let mut level = DISPLAYCONFIG_SDR_WHITE_LEVEL {
                header: DISPLAYCONFIG_DEVICE_INFO_HEADER {
                    r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,
                    size: u32::try_from(size_of::<DISPLAYCONFIG_SDR_WHITE_LEVEL>()).unwrap_or_default(),
                    adapterId: path.targetInfo.adapterId,
                    id: path.targetInfo.id,
                },
                ..Default::default()
            };
            if DisplayConfigGetDeviceInfo(&raw mut name.header) == 0
                && name.viewGdiDeviceName == about.DeviceName
                && DisplayConfigGetDeviceInfo(&raw mut level.header) == 0
            {
                #[expect(clippy::cast_precision_loss, reason = "it has a few thousand steps")]
                return Some(level.SDRWhiteLevel as f32 / 1000.0);
            }
        }
    }
    Some(USUAL)
}

fn about(screen: HMONITOR) -> Option<DXGI_OUTPUT_DESC1> {
    // SAFETY: the objects free themselves, and the calls give their answers back by value.
    unsafe {
        let all: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
        let cards = (0..).map_while(|n| all.EnumAdapters1(n).ok());
        let mut outputs = cards.flat_map(|card| (0..).map_while(move |n| card.EnumOutputs(n).ok()));
        outputs.find_map(|output| {
            output.cast::<IDXGIOutput6>().ok()?.GetDesc1().ok().filter(|about| about.Monitor == screen)
        })
    }
}

// GDI

/// Copies a part of the whole desktop. Screens to the left of the main one or above it have places below zero. Without
/// `CAPTUREBLT`, which lets the mouse pointer blink: see-through windows are there anyway, since Windows always mixes them in.
fn the_older_way(area: Rect, ours: &[isize]) -> Taken<Picture> {
    let (width, height) = (area.width(), area.height());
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
    // SAFETY: everything that is made here is freed here. The memory belongs to the bitmap, has four bytes for each point, and is
    // copied before the bitmap goes.
    unsafe {
        let desktop = GetDC(None);
        let memory = CreateCompatibleDC(Some(desktop));
        let points = CreateDIBSection(Some(desktop), &raw const info, DIB_RGB_COLORS, &raw mut there, None, 0)
            .map_err(|_| Problem::Other)
            .and_then(|bitmap| {
                let before = SelectObject(memory, bitmap.into());
                let done = OutOfSight::new(ours).and_then(|_hidden| {
                    let done = BitBlt(memory, 0, 0, width, height, Some(desktop), area.left, area.top, SRCCOPY);
                    let _ = GdiFlush();
                    done.map_err(|_| Problem::Other)
                });
                let bytes = length(width) as usize * length(height) as usize * 4;
                let points = done.map(|()| slice::from_raw_parts(there.cast::<u8>(), bytes).to_vec());
                SelectObject(memory, before);
                let _ = DeleteObject(bitmap.into());
                points
            });
        let _ = DeleteDC(memory);
        ReleaseDC(None, desktop);
        Ok(Picture { width: length(width), height: length(height), points: points? })
    }
}
