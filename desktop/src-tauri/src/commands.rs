//! What the pages can ask for. Which page may use which command stands in `capabilities/`.
//!
//! Commands without `async` run on the main thread. Everything that touches the shortcuts or a window has to.

use beckon_core::{
    act::{
        approval::{Answer, Kind},
        hands::Order,
        history::Lines,
        scope::Known,
    },
    preferences::Change,
    shortcut::Pressed,
    sign_in::{Step, Ways},
    talk::Event,
};
use beckon_pc::system::{self, Meters};
use beckon_protocol::protocol::{Character, TaskControlCommand};
use tauri::{Manager, State, WebviewWindow, ipc::Channel};

use beckon_sound::Devices;

use crate::{
    app::{App, AppEvent, Checked, Group, Help, Page},
    hotkeys::Name,
    surfaces::{MAIN, NUDGE, ORB_WINDOW},
    win,
};

#[tauri::command]
pub fn watch(window: WebviewWindow, app: State<'_, App>, channel: Channel<AppEvent>) {
    app.watch(window.label(), channel);
}

/// A click on the orb is the same as a tap on the shortcut (13.2).
#[tauri::command]
pub fn open_quick_bar(app: State<'_, App>) {
    app.talk(Event::OrbClicked);
}

#[tauri::command]
pub fn close_quick_bar(app: State<'_, App>, by_escape: bool) {
    app.surfaces.close_quick_bar(if by_escape { "escape" } else { "page" });
    if by_escape {
        app.talk(Event::Escape);
    }
}

#[tauri::command]
pub fn typing(app: State<'_, App>) {
    app.talk(Event::Typing);
}

#[tauri::command]
pub fn mute(app: State<'_, App>) {
    app.talk(Event::Mute);
}

#[tauri::command]
pub fn help(app: State<'_, App>, what: Help) {
    app.help(what);
}

#[tauri::command]
pub fn hide_quick_bar(app: State<'_, App>) {
    app.surfaces.hide_closed_bar();
}

#[tauri::command]
pub fn size_quick_bar(app: State<'_, App>, height: f64) {
    app.surfaces.size_quick_bar(height);
}

#[tauri::command]
pub fn size_nudge(app: State<'_, App>, width: f64, height: f64) {
    app.surfaces.size_nudge(width, height);
}

#[tauri::command]
pub fn size_card(app: State<'_, App>, height: f64) {
    app.surfaces.size_card(height);
}

#[tauri::command]
pub fn size_chip(app: State<'_, App>, width: f64, height: f64) {
    app.surfaces.size_chip(width, height);
}

/// The user has held a button on the card, or has cancelled.
#[tauri::command]
pub fn answer_question(app: State<'_, App>, id: String, answer: Answer) {
    app.order(Order::Answer { id, answer });
}

/// A click on something that was found, or that a task has made. It is checked like every other request to open something.
#[tauri::command]
pub fn open_found(window: WebviewWindow, app: State<'_, App>, reference: String) {
    // The bubble has done its work. If it can't be opened, the next one says why.
    if window.label() == NUDGE {
        app.end_nudge();
    }
    app.order(Order::Open(reference));
}

#[tauri::command]
pub fn control_task(app: State<'_, App>, id: &str, command: TaskControlCommand) {
    app.control_task(id, command);
}

/// The mouse or the keyboard is on the card of a task, or not any more. One that has ended stays for so long.
#[tauri::command]
pub fn keep_task(app: State<'_, App>, on: bool) {
    app.with_tasks(|tasks, now| tasks.using(on, now));
}

/// The user does not want to see the card any more. The task goes on, as with Alt + F4.
#[tauri::command]
pub fn close_task(app: State<'_, App>) {
    app.with_tasks(|tasks, _| tasks.close());
}

/// The mouse has clicked on the card. Not on the main thread, because it asks Windows about other windows.
#[tauri::command]
pub async fn leave_card(app: State<'_, App>) -> Result<(), String> {
    app.surfaces.leave_card();
    // On a slow PC, the same click can give the card the keyboard once more, after it has gone back.
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    if !app.asks() {
        app.surfaces.leave_card();
    }
    Ok(())
}

#[tauri::command]
pub async fn undo_task(app: State<'_, App>, id: String) -> Result<(), String> {
    app.undo_task(&id).await;
    Ok(())
}

#[tauri::command]
pub fn open_source(app: State<'_, App>, address: &str) {
    app.open_source(address);
}

#[tauri::command]
pub fn go_to(app: State<'_, App>, page: Page, group: Option<Group>) {
    app.go_to(page, group);
}

/// The microphone button and the orb in the main window. What goes on there ends with a second click, as with Escape.
#[tauri::command]
pub fn talk_here(app: State<'_, App>, on: bool) {
    app.talk(if on { Event::TalkHere } else { Event::Escape });
}

#[tauri::command]
pub async fn copy_text(text: String) -> Result<(), String> {
    App::copy_text(&text)
}

/// The user has pressed a button under something that the assistant offers.
#[tauri::command]
pub fn answer_hint(app: State<'_, App>, id: u32, answer: &str) {
    app.answer_hint(id, answer);
}

#[tauri::command]
pub fn all_hints(app: State<'_, App>) {
    app.all_hints();
}

#[tauri::command]
pub async fn meters() -> Meters {
    system::meters()
}

#[tauri::command]
pub fn phrases(app: State<'_, App>) -> Vec<&'static str> {
    app.phrases()
}

#[tauri::command]
pub fn hear_sample(app: State<'_, App>, who: Option<Character>) {
    app.hear_sample(who);
}

#[tauri::command]
pub fn try_microphone(app: State<'_, App>, on: bool) -> Result<(), String> {
    app.try_microphone(on)
}

#[tauri::command]
pub fn finish_set_up(app: State<'_, App>) {
    app.finish_set_up();
}

/// Opens the texts of the licences, which stand beside the app.
#[tauri::command]
pub fn show_licences(app: State<'_, App>) -> Result<(), String> {
    let folder = app.handle.path().resource_dir().map_err(|_| "The file is not there.".to_owned())?;
    win::open_licences(&folder.join("licences.txt")).then_some(()).ok_or_else(|| "The file is not there.".to_owned())
}

#[tauri::command]
pub async fn activity(app: State<'_, App>, before: Option<i64>) -> Result<Lines, String> {
    app.activity(before).await
}

#[tauri::command]
pub async fn undo(app: State<'_, App>, id: String) -> Result<String, String> {
    app.undo(id).await
}

#[tauri::command]
pub fn ask_again(app: State<'_, App>, kind: Kind) {
    app.ask_again(kind);
}

#[tauri::command]
pub fn switch_folder(app: State<'_, App>, which: Known, on: bool) {
    app.switch_folder(which, on);
}

#[tauri::command]
pub async fn add_folder(app: State<'_, App>) -> Result<(), String> {
    app.add_folder().await
}

#[tauri::command]
pub fn remove_folder(app: State<'_, App>, path: &str) {
    app.remove_folder(path);
}

#[tauri::command]
pub fn ask(window: WebviewWindow, app: State<'_, App>, text: &str) -> Result<(), String> {
    app.ask(text, window.label() == MAIN)
}

#[tauri::command]
pub fn open_main(window: WebviewWindow, app: State<'_, App>) {
    // The first click of a double click has begun to listen, which nobody wanted.
    if window.label() == ORB_WINDOW {
        app.talk(Event::Escape);
    }
    app.open_main();
}

#[tauri::command]
pub fn close_main(app: State<'_, App>) {
    app.main_closes_by_hand();
    app.close_main();
}

#[tauri::command]
pub fn minimise_main(app: State<'_, App>) {
    app.surfaces.minimise_main();
}

#[tauri::command]
pub fn maximise_main(app: State<'_, App>) {
    app.surfaces.maximise_main();
}

#[tauri::command]
pub fn drag_orb(app: State<'_, App>) {
    app.surfaces.drag_orb();
}

#[tauri::command]
pub fn drop_orb(app: State<'_, App>) {
    app.surfaces.drop_orb();
}

#[tauri::command]
pub async fn sign_in_ways(app: State<'_, App>) -> Result<Ways, String> {
    app.ways().await
}

#[tauri::command]
pub async fn sign_in_with_google(app: State<'_, App>) -> Result<Step, String> {
    app.google().await
}

#[tauri::command]
pub fn reopen_browser(app: State<'_, App>) {
    app.reopen_browser();
}

#[tauri::command]
pub fn cancel_sign_in(app: State<'_, App>) {
    app.cancel_sign_in();
}

#[tauri::command]
pub async fn send_code(app: State<'_, App>, email: String) -> Result<i64, String> {
    app.send_code(&email).await
}

#[tauri::command]
pub async fn sign_in_with_code(app: State<'_, App>, code: String) -> Result<Step, String> {
    app.code(&code).await
}

#[tauri::command]
pub async fn move_here(app: State<'_, App>) -> Result<Step, String> {
    app.move_here().await
}

#[tauri::command]
pub async fn sign_out(app: State<'_, App>) -> Result<(), String> {
    app.sign_out().await;
    Ok(())
}

#[tauri::command]
pub fn record_shortcut(app: State<'_, App>, on: bool) {
    app.record_shortcut(on);
}

#[tauri::command]
pub fn check_shortcut(app: State<'_, App>, name: Name, pressed: Pressed) -> Checked {
    app.check_shortcut(name, &pressed)
}

#[tauri::command]
pub fn save_shortcut(app: State<'_, App>, name: Name, saved: &str) -> Result<(), String> {
    app.save_shortcut(name, saved)
}

#[tauri::command]
pub async fn set_preference(app: State<'_, App>, change: Change) -> Result<(), String> {
    app.set_preference(change).await
}

/// Asking for the devices can take a while, so it happens away from the main thread.
#[tauri::command]
pub async fn sound_devices() -> Devices {
    beckon_sound::devices()
}
