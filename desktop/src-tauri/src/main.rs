//! Beckon for Windows. This crate holds what touches Windows. Everything else is in `beckon-core`.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod commands;
mod hotkeys;
mod surfaces;
mod talker;
mod tray;
mod vault;
mod win;

use std::time::Duration;

use tauri::{Manager, RunEvent, WindowEvent, async_runtime::spawn};

use crate::{app::App, win::listen::Change};

fn main() {
    tauri::Builder::default()
        // It has to be the first one. A second start only brings the first one to the front.
        .plugin(tauri_plugin_single_instance::init(|handle, _, _| {
            if let Some(app) = handle.try_state::<App>() {
                app.open_main();
            }
        }))
        .invoke_handler(tauri::generate_handler![
            commands::watch,
            commands::open_quick_bar,
            commands::close_quick_bar,
            commands::hide_quick_bar,
            commands::size_quick_bar,
            commands::size_nudge,
            commands::typing,
            commands::mute,
            commands::help,
            commands::ask,
            commands::open_main,
            commands::close_main,
            commands::minimise_main,
            commands::maximise_main,
            commands::drag_orb,
            commands::drop_orb,
            commands::sign_in_ways,
            commands::sign_in_with_google,
            commands::reopen_browser,
            commands::cancel_sign_in,
            commands::send_code,
            commands::sign_in_with_code,
            commands::move_here,
            commands::sign_out,
            commands::record_shortcut,
            commands::check_shortcut,
            commands::save_shortcut,
            commands::set_preference,
            commands::sound_devices,
        ])
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                window.state::<App>().page_is_gone(window.label());
            }
        })
        .setup(|setup| {
            let handle = setup.handle();
            let app = App::new(handle)?;
            app.log.event_with("app.started", app::VERSION);
            setup.manage(app);
            note_crashes(handle);
            tray::create(handle)?;
            listen_to_windows(handle)?;
            let handle = handle.clone();
            spawn(async move { handle.state::<App>().start().await });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app can start")
        .run(|_, event| {
            // The app stays in the tray when its last window is closed. Only "Quit" ends it, and that has a code.
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                api.prevent_exit();
            }
        });
}

/// Writes down where the app has failed, on this PC only (13.13). What it was working on is never written.
fn note_crashes(handle: &tauri::AppHandle) {
    let handle = handle.clone();
    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        let place = panic.location().map_or_else(String::new, |at| {
            let file = at.file().rsplit(['/', '\\']).next().unwrap_or_default();
            format!("{file} {}", at.line())
        });
        handle.state::<App>().log.event_with("app.failed", &place);
        usual(panic);
    }));
}

/// Follows what changes in Windows. Several messages can come for one change, so the app waits until they are over.
fn listen_to_windows(handle: &tauri::AppHandle) -> Result<(), windows::core::Error> {
    let handle = handle.clone();
    let count = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
    win::listen::start(move |change| match change {
        Change::Awake => handle.state::<App>().awake(),
        Change::Locked(locked) => handle.state::<App>().lock(locked),
        Change::Desktop => {
            use std::sync::atomic::Ordering::SeqCst;
            let (handle, count) = (handle.clone(), count.clone());
            let number = count.fetch_add(1, SeqCst) + 1;
            spawn(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                if count.load(SeqCst) == number {
                    let app = handle.clone();
                    let _ = handle.run_on_main_thread(move || app.state::<App>().desktop_has_changed());
                }
            });
        }
    })
}
