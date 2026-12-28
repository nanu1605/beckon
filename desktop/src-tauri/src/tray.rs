//! The icon in the tray (spec 13.1, 15.5). It is always there while the app runs.

use beckon_core::tray::{cross_out, dot};
use beckon_protocol::{identity::SHORT_NAME, short_name};
use tauri::{
    AppHandle, Manager,
    image::Image,
    include_image,
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::{app::App, win};

const ID: &str = "beckon";

/// What the icon says besides that the app runs.
#[derive(Clone, Copy, Default)]
pub struct Sign {
    pub offline: bool,
    pub muted: bool,
    /// A question about an approval waits for the user.
    pub waits: bool,
}

/// The icon for the present taskbar. Both were drawn for this size.
fn icon(Sign { muted, waits, .. }: Sign) -> Image<'static> {
    let light = win::taskbar_is_light();
    let icon = if light {
        include_image!("../../brand/tray-icon/beckon-tray-for-light-taskbar-32.png")
    } else {
        include_image!("../../brand/tray-icon/beckon-tray-for-dark-taskbar-32.png")
    };
    if !muted && !waits {
        return icon;
    }
    let (width, height) = (icon.width(), icon.height());
    let mut pixels = icon.rgba().to_vec();
    if muted {
        cross_out(&mut pixels, width as usize, light);
    }
    if waits {
        dot(&mut pixels, width as usize, light);
    }
    Image::new_owned(pixels, width, height)
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id("open", concat!("Open ", short_name!())).build(app)?;
    let quit = MenuItemBuilder::with_id("quit", concat!("Quit ", short_name!())).build(app)?;
    let menu = MenuBuilder::new(app).item(&open).separator().item(&quit).build()?;
    TrayIconBuilder::with_id(ID)
        .icon(icon(Sign::default()))
        .tooltip(SHORT_NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => app.state::<App>().open_main(),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                tray.app_handle().state::<App>().open_main();
            }
        })
        .build(app)?;
    Ok(())
}

/// The user has quit, and something still has to come to its end.
pub fn ends_later(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(ID) {
        let _ = tray.set_tooltip(Some(concat!(short_name!(), " finishes something, and then it ends")));
    }
}

/// Takes the icon and the words that fit the present state and the colours of the taskbar.
pub fn show(app: &AppHandle, sign: Sign) {
    let Some(tray) = app.tray_by_id(ID) else { return };
    let _ = tray.set_icon(Some(icon(sign)));
    let _ = tray.set_tooltip(Some(match sign {
        Sign { waits: true, .. } => concat!(short_name!(), " waits for your approval"),
        Sign { offline: true, .. } => concat!(short_name!(), " is offline"),
        Sign { muted: true, .. } => concat!(short_name!(), ", microphone muted"),
        _ => SHORT_NAME,
    }));
}
