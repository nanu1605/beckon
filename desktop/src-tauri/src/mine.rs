//! The user's own lists in the main window (spec 13.4): reminders, what is remembered, routines and reports. The server keeps the first
//! three, and the reports are files on this PC.

use std::{sync::mpsc, time::Duration};

use beckon_core::{
    act::hands::{Order, Report},
    api::{ApiError, Mine},
};
use beckon_protocol::protocol::{
    ChangeReminder, Fact, NewReminder, Reminder, RemindersPage, Routine, RoutineRan, WriteRoutine,
};
use tauri::{State, async_runtime::spawn_blocking};

use crate::app::App;

type Said<T> = Result<T, String>;

/// What the page says when something has not worked. The sentences of the server are for the user.
fn why(error: ApiError) -> String {
    error.message().to_owned()
}

#[tauri::command]
pub async fn reminders(app: State<'_, App>) -> Said<RemindersPage> {
    app.session.reminders().await.map_err(why)
}

#[tauri::command]
pub async fn add_reminder(app: State<'_, App>, reminder: NewReminder) -> Said<Reminder> {
    app.session.add_reminder(&reminder).await.map_err(why)
}

#[tauri::command]
pub async fn change_reminder(app: State<'_, App>, id: String, change: ChangeReminder) -> Said<Reminder> {
    app.session.change_reminder(&id, &change).await.map_err(why)
}

#[tauri::command]
pub async fn delete_reminder(app: State<'_, App>, id: String) -> Said<()> {
    app.session.delete(&Mine::Reminder(id)).await.map_err(why)
}

#[tauri::command]
pub async fn memories(app: State<'_, App>) -> Said<Vec<Fact>> {
    app.session.memories().await.map_err(why)
}

#[tauri::command]
pub async fn add_memory(app: State<'_, App>, text: String) -> Said<Fact> {
    app.session.add_memory(&text).await.map_err(why)
}

#[tauri::command]
pub async fn change_memory(app: State<'_, App>, id: String, text: String) -> Said<Fact> {
    app.session.change_memory(&id, &text).await.map_err(why)
}

#[tauri::command]
pub async fn delete_memory(app: State<'_, App>, id: String) -> Said<()> {
    app.session.delete(&Mine::Memory(id)).await.map_err(why)
}

#[tauri::command]
pub async fn forget_everything(app: State<'_, App>) -> Said<()> {
    app.session.delete(&Mine::Memories).await.map_err(why)
}

#[tauri::command]
pub async fn routines(app: State<'_, App>) -> Said<Vec<Routine>> {
    app.session.routines().await.map_err(why)
}

#[tauri::command]
pub async fn add_routine(app: State<'_, App>, routine: WriteRoutine) -> Said<Routine> {
    app.session.add_routine(&routine).await.map_err(why)
}

#[tauri::command]
pub async fn change_routine(app: State<'_, App>, id: String, routine: WriteRoutine) -> Said<Routine> {
    app.session.change_routine(&id, &routine).await.map_err(why)
}

#[tauri::command]
pub async fn delete_routine(app: State<'_, App>, id: String) -> Said<()> {
    app.session.delete(&Mine::Routine(id)).await.map_err(why)
}

#[tauri::command]
pub async fn run_routine(app: State<'_, App>, id: String) -> Said<RoutineRan> {
    app.session.run_routine(&id).await.map_err(why)
}

/// The reports that are still in their folder.
#[tauri::command]
pub async fn reports(app: State<'_, App>) -> Said<Vec<Report>> {
    let (tell, hear) = mpsc::channel();
    app.order(Order::Reports(tell));
    let found = spawn_blocking(move || hear.recv_timeout(Duration::from_secs(30))).await;
    found
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| "The PC is busy with something else. Try again in a moment.".to_owned())
}

#[tauri::command]
pub fn show_in_folder(app: State<'_, App>, reference: String) {
    app.order(Order::Show(reference));
}

/// Empties the page "Activity", on the server and here.
#[tauri::command]
pub async fn clear_activity(app: State<'_, App>) -> Said<()> {
    app.session.delete(&Mine::Activity).await.map_err(why)?;
    app.forget_the_activity();
    Ok(())
}

/// Deletes what was said and typed.
#[tauri::command]
pub async fn delete_conversations(app: State<'_, App>) -> Said<()> {
    app.session.delete(&Mine::Conversations).await.map_err(why)
}
