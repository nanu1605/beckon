//! The icon in the tray (spec 13.1, 15.5). It is always there while the app runs.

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

/// The icon for the present taskbar. Both were drawn for this size.
fn icon() -> Image<'static> {
    if win::taskbar_is_light() {
        include_image!("../../brand/tray-icon/beckon-tray-for-light-taskbar-32.png")
    } else {
        include_image!("../../brand/tray-icon/beckon-tray-for-dark-taskbar-32.png")
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id("open", concat!("Open ", short_name!())).build(app)?;
    let quit = MenuItemBuilder::with_id("quit", concat!("Quit ", short_name!())).build(app)?;
    let menu = MenuBuilder::new(app).item(&open).separator().item(&quit).build()?;
    TrayIconBuilder::with_id(ID)
        .icon(icon())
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

/// Takes the icon that fits the taskbar, after the user has changed its colours.
pub fn refresh(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(ID) {
        let _ = tray.set_icon(Some(icon()));
    }
}

pub fn set_online(app: &AppHandle, online: bool) {
    if let Some(tray) = app.tray_by_id(ID) {
        let _ = tray.set_tooltip(Some(if online { SHORT_NAME } else { concat!(short_name!(), " is offline") }));
    }
}
