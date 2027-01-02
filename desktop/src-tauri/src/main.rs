//! Beckon for Windows. This crate holds what touches Windows. Everything else is in `beckon-core`.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod act;
mod app;
mod commands;
mod glass;
mod hints;
mod hotkeys;
mod look;
mod mine;
mod set_up;
mod surfaces;
mod talker;
mod tasks;
mod tray;
mod vault;
mod win;

use std::time::Duration;

use beckon_core::act::documents;
use beckon_pc::{system::with_windows::BY_WINDOWS, toast::STARTED_BY_A_CLICK};
use tauri::{
    Manager, RESTART_EXIT_CODE, RunEvent, WindowEvent,
    async_runtime::{spawn, spawn_blocking},
};

use crate::{app::App, win::listen::Change};

fn main() {
    // This program starts itself once more to read a document, and that second one does nothing else.
    if let Some(code) = documents::child::serve() {
        std::process::exit(code);
    }
    win::ends_late();
    // Windows starts the app for a click on a notification that is older than this run of it. Nobody expects a window then.
    let for_a_click = |arguments: &[String]| arguments.iter().any(|argument| argument == STARTED_BY_A_CLICK);
    let arguments = std::env::args().collect::<Vec<_>>();
    let quietly = for_a_click(&arguments);
    let by_windows = |arguments: &[String]| arguments.iter().any(|argument| argument == BY_WINDOWS);
    let hidden = by_windows(&arguments);
    tauri::Builder::default()
        // It has to be the first one. A second start only brings the first one to the front.
        .plugin(tauri_plugin_single_instance::init(move |handle, arguments, _| {
            if let Some(app) = handle.try_state::<App>()
                && !for_a_click(&arguments)
                && !by_windows(&arguments)
            {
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
            commands::size_card,
            commands::size_chip,
            commands::answer_question,
            commands::open_found,
            commands::open_source,
            commands::control_task,
            commands::keep_task,
            commands::close_task,
            commands::leave_card,
            commands::undo_task,
            commands::go_to,
            commands::talk_here,
            commands::copy_text,
            commands::answer_hint,
            commands::all_hints,
            commands::meters,
            commands::phrases,
            commands::hear_sample,
            commands::try_microphone,
            commands::finish_set_up,
            commands::show_licences,
            mine::reminders,
            mine::add_reminder,
            mine::change_reminder,
            mine::delete_reminder,
            mine::memories,
            mine::add_memory,
            mine::change_memory,
            mine::delete_memory,
            mine::forget_everything,
            mine::routines,
            mine::add_routine,
            mine::change_routine,
            mine::delete_routine,
            mine::run_routine,
            mine::reports,
            mine::show_in_folder,
            mine::clear_activity,
            mine::delete_conversations,
            commands::activity,
            commands::undo,
            commands::ask_again,
            commands::switch_folder,
            commands::add_folder,
            commands::remove_folder,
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
        .setup(move |setup| {
            let handle = setup.handle();
            let app = App::new(handle)?;
            app.log.event_with("app.started", app::VERSION);
            setup.manage(app);
            note_crashes(handle);
            tray::create(handle)?;
            listen_to_windows(handle)?;
            let clicks = handle.clone();
            spawn_blocking(move || clicks.state::<App>().listen_to_toasts());
            let clock = handle.clone();
            spawn(async move { clock.state::<App>().watch_the_clock().await });
            let tasks = handle.clone();
            spawn(async move { tasks.state::<App>().watch_the_tasks().await });
            let look = handle.clone();
            spawn(async move { look.state::<App>().watch_the_look().await });
            let hints = handle.clone();
            spawn(async move { hints.state::<App>().watch_for_hints().await });
            let handle = handle.clone();
            spawn(async move { handle.state::<App>().start(quietly, hidden).await });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app can start")
        .run(|handle, event| {
            let RunEvent::ExitRequested { code, api, .. } = event else { return };
            // The app stays in the tray when its last window is closed. Only "Quit" ends it, and that has a code.
            if code.is_none() || code != Some(RESTART_EXIT_CODE) && !handle.state::<App>().may_end() {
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
