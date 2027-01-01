//! Lists the commands that a page may ask for. Without this list, every window could use all of them. Which window may use
//! which command stands in `capabilities/` (spec 17.5).

const COMMANDS: &[&str] = &[
    "watch",
    "open_quick_bar",
    "close_quick_bar",
    "hide_quick_bar",
    "size_quick_bar",
    "size_nudge",
    "size_card",
    "size_chip",
    "answer_question",
    "open_found",
    "open_source",
    "control_task",
    "keep_task",
    "undo_task",
    "go_to",
    "activity",
    "undo",
    "ask_again",
    "switch_folder",
    "add_folder",
    "remove_folder",
    "typing",
    "mute",
    "help",
    "ask",
    "open_main",
    "minimise_main",
    "maximise_main",
    "close_main",
    "drag_orb",
    "drop_orb",
    "sign_in_ways",
    "sign_in_with_google",
    "reopen_browser",
    "cancel_sign_in",
    "send_code",
    "sign_in_with_code",
    "move_here",
    "sign_out",
    "record_shortcut",
    "check_shortcut",
    "save_shortcut",
    "set_preference",
    "sound_devices",
];

fn main() {
    let attributes = tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    tauri_build::try_build(attributes).expect("the settings of the app are right");
}
