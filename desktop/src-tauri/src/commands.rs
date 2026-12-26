//! What the pages can ask for. Which page may use which command stands in `capabilities/`.
//!
//! Commands without `async` run on the main thread. Everything that touches the shortcuts or a window has to.

use beckon_core::{
    shortcut::Pressed,
    sign_in::{Step, Ways},
};
use tauri::{State, WebviewWindow, ipc::Channel};

use crate::app::{App, AppEvent, Checked};

#[tauri::command]
pub fn watch(window: WebviewWindow, app: State<'_, App>, channel: Channel<AppEvent>) {
    app.watch(window.label(), channel);
}

#[tauri::command]
pub fn open_quick_bar(app: State<'_, App>) {
    app.surfaces.open_quick_bar();
}

#[tauri::command]
pub fn close_quick_bar(app: State<'_, App>) {
    app.surfaces.close_quick_bar();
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
pub fn ask(app: State<'_, App>, text: &str) -> Result<(), String> {
    app.ask(text)
}

#[tauri::command]
pub fn open_main(app: State<'_, App>) {
    app.open_main();
}

#[tauri::command]
pub fn close_main(app: State<'_, App>) {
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
pub fn check_shortcut(app: State<'_, App>, pressed: Pressed) -> Checked {
    app.check_shortcut(&pressed)
}

#[tauri::command]
pub fn save_talk_shortcut(app: State<'_, App>, saved: &str) -> Result<(), String> {
    app.save_talk_shortcut(saved)
}
