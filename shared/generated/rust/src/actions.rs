// Generated from shared/actions by "npm run generate" in shared/. Do not edit.

use serde::{Deserialize, Serialize};

/// Opens an app, optionally with a file or web address.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppOpenParameters {
    /// App name as the user said it, e.g. 'Chrome', 'VS Code'.
    pub name: String,
    /// Optional file reference or web address to open in the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// True to open another window if the app is already running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_window: Option<bool>,
}

impl std::fmt::Debug for AppOpenParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AppOpenParameters")
    }
}

/// Closes an app or the current window.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppCloseParameters {
    /// App name, or 'this' for the window in use.
    pub name: String,
    /// True to close every window of the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub all_windows: Option<bool>,
}

impl std::fmt::Debug for AppCloseParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AppCloseParameters")
    }
}

/// Only if no app is named.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AppSwitchParametersDirection {
    #[serde(rename = "next")]
    Next,
    #[serde(rename = "previous")]
    Previous,
}

/// Brings an app to the front.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppSwitchParameters {
    /// App name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Only if no app is named.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<AppSwitchParametersDirection>,
}

impl std::fmt::Debug for AppSwitchParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AppSwitchParameters")
    }
}

/// 'restore' is back to normal size.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AppMinimiseParametersState {
    #[serde(rename = "minimise")]
    Minimise,
    #[serde(rename = "maximise")]
    Maximise,
    #[serde(rename = "restore")]
    Restore,
}

/// Minimises, maximises or restores a window, or shows the desktop.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppMinimiseParameters {
    /// 'this' for the window in use, an app name, or 'all'. 'all' with 'minimise' shows the desktop.
    pub target: String,
    /// 'restore' is back to normal size.
    pub state: AppMinimiseParametersState,
}

impl std::fmt::Debug for AppMinimiseParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AppMinimiseParameters")
    }
}

/// Sets, raises, lowers or mutes the volume.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemVolumeParameters {
    /// New volume in percent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<i64>,
    /// Percent to raise it by, negative to lower, e.g. -10 for 'thoda kam karo'.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<i64>,
    /// True to mute, false to unmute.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mute: Option<bool>,
}

impl std::fmt::Debug for SystemVolumeParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemVolumeParameters")
    }
}

/// 'play' carries on what was paused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SystemMediaParametersCommand {
    #[serde(rename = "play")]
    Play,
    #[serde(rename = "pause")]
    Pause,
    #[serde(rename = "next")]
    Next,
    #[serde(rename = "previous")]
    Previous,
    #[serde(rename = "stop")]
    Stop,
}

/// Plays, pauses, stops or skips what is already playing.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemMediaParameters {
    /// 'play' carries on what was paused.
    pub command: SystemMediaParametersCommand,
}

impl std::fmt::Debug for SystemMediaParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemMediaParameters")
    }
}

/// Sets or changes the screen brightness.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemBrightnessParameters {
    /// New brightness in percent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<i64>,
    /// Percent to raise it by, negative to lower, e.g. 10 for 'thoda badhao'.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<i64>,
}

impl std::fmt::Debug for SystemBrightnessParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemBrightnessParameters")
    }
}

/// On or off.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SystemBluetoothParametersState {
    #[serde(rename = "on")]
    On,
    #[serde(rename = "off")]
    Off,
}

/// Turns Bluetooth on or off.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemBluetoothParameters {
    /// On or off.
    pub state: SystemBluetoothParametersState,
}

impl std::fmt::Debug for SystemBluetoothParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemBluetoothParameters")
    }
}

/// Locks the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemLockParameters {}

impl std::fmt::Debug for SystemLockParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemLockParameters")
    }
}

/// Puts the PC to sleep.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemSleepParameters {}

impl std::fmt::Debug for SystemSleepParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemSleepParameters")
    }
}

/// Shut down, or restart.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SystemPowerParametersMode {
    #[serde(rename = "shutdown")]
    Shutdown,
    #[serde(rename = "restart")]
    Restart,
}

/// Shuts down or restarts the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemPowerParameters {
    /// Shut down, or restart.
    pub mode: SystemPowerParametersMode,
}

impl std::fmt::Debug for SystemPowerParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemPowerParameters")
    }
}

/// Use 'screen' if the user does not say.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SystemScreenshotParametersArea {
    #[serde(rename = "screen")]
    Screen,
    #[serde(rename = "window")]
    Window,
    #[serde(rename = "all_screens")]
    AllScreens,
}

/// Takes a screenshot and saves it on the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemScreenshotParameters {
    /// Use 'screen' if the user does not say.
    pub area: SystemScreenshotParametersArea,
}

impl std::fmt::Debug for SystemScreenshotParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SystemScreenshotParameters")
    }
}

/// What to look for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FilesFindParametersKind {
    #[serde(rename = "document")]
    Document,
    #[serde(rename = "spreadsheet")]
    Spreadsheet,
    #[serde(rename = "pdf")]
    Pdf,
    #[serde(rename = "image")]
    Image,
    #[serde(rename = "video")]
    Video,
    #[serde(rename = "audio")]
    Audio,
    #[serde(rename = "folder")]
    Folder,
    #[serde(rename = "any")]
    Any,
}

/// Leave out for the best match first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FilesFindParametersSort {
    #[serde(rename = "newest")]
    Newest,
    #[serde(rename = "oldest")]
    Oldest,
    #[serde(rename = "largest")]
    Largest,
    #[serde(rename = "name")]
    Name,
}

/// Finds files or folders.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilesFindParameters {
    /// Words from the name, or a file ending like '.zip' or '.pptx'. Leave out if the user gave none: 'recent', 'latest' and 'downloaded' are no names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    /// What to look for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<FilesFindParametersKind>,
    /// When it was saved or changed: 'today', 'yesterday', 'this week', or a date range like '2026-12-01..2026-12-07'. Leave out for 'recently' and 'latest', and sort by newest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
    /// 'downloads', 'desktop', 'documents', 'pictures', or another folder by name or reference. Leave out to search everywhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#where: Option<String>,
    /// Leave out for the best match first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort: Option<FilesFindParametersSort>,
    /// Default 5. Give more when the user means all of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<i64>,
}

impl std::fmt::Debug for FilesFindParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FilesFindParameters")
    }
}

/// Opens a file or folder, or shows it in File Explorer.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilesOpenParameters {
    /// Reference from files_find.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
    /// Full path, or a folder such as 'downloads', only if there is no ref.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// True to show it in File Explorer instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reveal: Option<bool>,
}

impl std::fmt::Debug for FilesOpenParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FilesOpenParameters")
    }
}

/// Creates a folder.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilesNewFolderParameters {
    /// Folder to make it in, e.g. 'desktop'.
    pub parent: String,
    /// Name of the new folder.
    pub name: String,
}

impl std::fmt::Debug for FilesNewFolderParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FilesNewFolderParameters")
    }
}

/// 'folder' to move it there, 'name' to rename it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FilesMoveRenameParametersItemToIs {
    #[serde(rename = "folder")]
    Folder,
    #[serde(rename = "name")]
    Name,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilesMoveRenameParametersItem {
    /// A file reference from files_find.
    pub from: String,
    /// Destination folder or new name. The app finds a folder by its name, such as 'Bills', so do not look for it first.
    pub to: String,
    /// 'folder' to move it there, 'name' to rename it.
    pub to_is: FilesMoveRenameParametersItemToIs,
}

impl std::fmt::Debug for FilesMoveRenameParametersItem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FilesMoveRenameParametersItem")
    }
}

/// Moves or renames files and folders.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilesMoveRenameParameters {
    /// Everything to move or rename.
    pub items: Vec<FilesMoveRenameParametersItem>,
}

impl std::fmt::Debug for FilesMoveRenameParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FilesMoveRenameParameters")
    }
}

/// Sends files to the Recycle Bin.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilesDeleteParameters {
    /// File references from files_find, at most 200.
    pub items: Vec<String>,
}

impl std::fmt::Debug for FilesDeleteParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FilesDeleteParameters")
    }
}

/// Reads the text of a document so the assistant can answer, summarise or use it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FilesReadParameters {
    /// Reference from files_find.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
    /// Full path, only if there is no ref.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl std::fmt::Debug for FilesReadParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FilesReadParameters")
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateSpreadsheetParametersSheetFormula {
    /// E.g. 'D2'.
    pub cell: String,
    /// E.g. '=B2*C2'.
    pub formula: String,
}

impl std::fmt::Debug for CreateSpreadsheetParametersSheetFormula {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CreateSpreadsheetParametersSheetFormula")
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateSpreadsheetParametersSheet {
    /// Sheet name.
    pub name: String,
    /// Column headings, shown in row 1.
    pub columns: Vec<String>,
    /// Rows from row 2 down, cells in column order. Numbers as plain digits like 1250.50, dates like 2026-12-25.
    pub rows: Vec<Vec<String>>,
    /// Cells worked out by a formula.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formulas: Option<Vec<CreateSpreadsheetParametersSheetFormula>>,
    /// Excel format of each column, in order, e.g. '#,##0.00', or '' for text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number_formats: Option<Vec<String>>,
    /// Headings of the columns to add up in a last row, e.g. 'Amount'.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totals_row: Option<Vec<String>>,
    /// True to keep the headings in view when scrolling.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frozen_header: Option<bool>,
}

impl std::fmt::Debug for CreateSpreadsheetParametersSheet {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CreateSpreadsheetParametersSheet")
    }
}

/// Makes an Excel file.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateSpreadsheetParameters {
    /// Title of the file.
    pub title: String,
    /// One or more sheets.
    pub sheets: Vec<CreateSpreadsheetParametersSheet>,
    /// Folder to save in. Leave out for Documents\Beckon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save_to: Option<String>,
    /// True to open it when it is ready.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_after: Option<bool>,
}

impl std::fmt::Debug for CreateSpreadsheetParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CreateSpreadsheetParameters")
    }
}

/// 'docx' is Word. Use it unless the user asks for PDF.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CreateDocumentParametersFormat {
    #[serde(rename = "docx")]
    Docx,
    #[serde(rename = "pdf")]
    Pdf,
}

/// What this block is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CreateDocumentParametersBlockKind {
    #[serde(rename = "heading")]
    Heading,
    #[serde(rename = "paragraph")]
    Paragraph,
    #[serde(rename = "bullet_list")]
    BulletList,
    #[serde(rename = "numbered_list")]
    NumberedList,
    #[serde(rename = "table")]
    Table,
    #[serde(rename = "page_break")]
    PageBreak,
    #[serde(rename = "sources")]
    Sources,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateDocumentParametersBlock {
    /// What this block is.
    pub kind: CreateDocumentParametersBlockKind,
    /// For a heading or paragraph.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// For a list or sources, one entry each. Give a source as its name and link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<String>>,
    /// For a table, rows of cells with the headings first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<Vec<String>>>,
}

impl std::fmt::Debug for CreateDocumentParametersBlock {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CreateDocumentParametersBlock")
    }
}

/// Makes a Word or PDF document.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateDocumentParameters {
    /// 'docx' is Word. Use it unless the user asks for PDF.
    pub format: CreateDocumentParametersFormat,
    /// Title of the document.
    pub title: String,
    /// The content, in order.
    pub blocks: Vec<CreateDocumentParametersBlock>,
    /// Folder to save in. Leave out for Documents\Beckon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save_to: Option<String>,
    /// True to open it when it is ready.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_after: Option<bool>,
}

impl std::fmt::Debug for CreateDocumentParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CreateDocumentParameters")
    }
}

/// Saves a quick note, or adds to an existing one.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateNoteParameters {
    /// Short title for a new note. Make one up if the user gives none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// What to write down.
    pub text: String,
    /// Title of an existing note to add to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub append_to: Option<String>,
}

impl std::fmt::Debug for CreateNoteParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CreateNoteParameters")
    }
}

/// Opens a ready-written email in the user's mail app. It never sends.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateEmailDraftParameters {
    /// Email addresses. If you do not know one, give the person's name. Never guess an address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Vec<String>>,
    /// People to copy in, given the same way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cc: Option<Vec<String>>,
    /// Subject line.
    pub subject: String,
    /// The full email, as plain text.
    pub body: String,
    /// File references from files_find.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<String>>,
}

impl std::fmt::Debug for CreateEmailDraftParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CreateEmailDraftParameters")
    }
}

/// Opens a website.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebOpenParameters {
    /// Full web address, only as the user has said it or as it stands in a result. Never one that you remember.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Name of the site, in all other cases.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
}

impl std::fmt::Debug for WebOpenParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WebOpenParameters")
    }
}

/// If the user does not say, use 'web' to search and 'youtube' to play.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum WebSearchPlayParametersWhere {
    #[serde(rename = "web")]
    Web,
    #[serde(rename = "youtube")]
    Youtube,
    #[serde(rename = "youtube_music")]
    YoutubeMusic,
    #[serde(rename = "spotify")]
    Spotify,
    #[serde(rename = "maps")]
    Maps,
    #[serde(rename = "images")]
    Images,
}

/// Searches the web, YouTube and other places, or plays something.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebSearchPlayParameters {
    /// What to search for or play.
    pub query: String,
    /// If the user does not say, use 'web' to search and 'youtube' to play.
    pub r#where: WebSearchPlayParametersWhere,
    /// True to start playing it, false to only show results.
    pub play: bool,
}

impl std::fmt::Debug for WebSearchPlayParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WebSearchPlayParameters")
    }
}

/// Answers a question that needs current information.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebLiveAnswerParameters {
    /// The full question, with the city or date where it matters.
    pub question: String,
}

impl std::fmt::Debug for WebLiveAnswerParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WebLiveAnswerParameters")
    }
}

/// 'quick' is about 5 sources, 'full' up to 12. Use 'quick' unless the user wants depth.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum WebResearchReportParametersDepth {
    #[serde(rename = "quick")]
    Quick,
    #[serde(rename = "full")]
    Full,
}

/// 'docx' is Word. Use it unless the user asks for PDF.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum WebResearchReportParametersFormat {
    #[serde(rename = "docx")]
    Docx,
    #[serde(rename = "pdf")]
    Pdf,
}

/// Researches a topic and writes a report with sources.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebResearchReportParameters {
    /// What to research, with any limits the user gave, such as a budget.
    pub topic: String,
    /// 'quick' is about 5 sources, 'full' up to 12. Use 'quick' unless the user wants depth.
    pub depth: WebResearchReportParametersDepth,
    /// 'docx' is Word. Use it unless the user asks for PDF.
    pub format: WebResearchReportParametersFormat,
}

impl std::fmt::Debug for WebResearchReportParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WebResearchReportParameters")
    }
}

/// Use 'screen' unless the user means one window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ScreenExplainParametersArea {
    #[serde(rename = "active_window")]
    ActiveWindow,
    #[serde(rename = "screen")]
    Screen,
}

/// Looks at the screen and answers a question about it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScreenExplainParameters {
    /// What the user wants to know, in their words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    /// Use 'screen' unless the user means one window.
    pub area: ScreenExplainParametersArea,
}

impl std::fmt::Debug for ScreenExplainParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ScreenExplainParameters")
    }
}

/// Read what was copied, or write new text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ClipboardParametersOp {
    #[serde(rename = "read")]
    Read,
    #[serde(rename = "write")]
    Write,
}

/// Reads the copied text, or puts text on the clipboard.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClipboardParameters {
    /// Read what was copied, or write new text.
    pub op: ClipboardParametersOp,
    /// The text to copy, for 'write', up to 20,000 characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl std::fmt::Debug for ClipboardParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ClipboardParameters")
    }
}

/// Types what the user says into the app they are using.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TypeTextParameters {
    /// Exactly what to type, up to 5,000 characters per call.
    pub text: String,
    /// True only if the user says to press Enter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub press_enter: Option<bool>,
}

impl std::fmt::Debug for TypeTextParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TypeTextParameters")
    }
}

/// What to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum RemindersParametersOp {
    #[serde(rename = "create")]
    Create,
    #[serde(rename = "list")]
    List,
    #[serde(rename = "cancel")]
    Cancel,
    #[serde(rename = "snooze")]
    Snooze,
}

/// Leave out if it happens once.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum RemindersParametersRepeat {
    #[serde(rename = "daily")]
    Daily,
    #[serde(rename = "weekdays")]
    Weekdays,
    #[serde(rename = "weekly")]
    Weekly,
    #[serde(rename = "monthly")]
    Monthly,
    #[serde(rename = "yearly")]
    Yearly,
}

/// Sets, lists, cancels and snoozes reminders and timers.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemindersParameters {
    /// What to do.
    pub op: RemindersParametersOp,
    /// What to remind about. To cancel or snooze: the ref from a result, or the user's words for it, such as 'all timers' or 'the ten-minute timer'.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Local date and time it is due, like 2026-12-25T16:00. If it repeats, the first time. To cancel: only if the user names the time; of one that repeats, only that one is left out. To snooze: the new time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
    /// Leave out if it happens once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<RemindersParametersRepeat>,
    /// Seconds for a timer or snooze, e.g. 600 for ten minutes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<i64>,
}

impl std::fmt::Debug for RemindersParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RemindersParameters")
    }
}

/// What to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum MemoryParametersOp {
    #[serde(rename = "remember")]
    Remember,
    #[serde(rename = "recall")]
    Recall,
    #[serde(rename = "forget")]
    Forget,
    #[serde(rename = "list")]
    List,
}

/// Remembers, recalls and forgets facts about the user.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MemoryParameters {
    /// What to do.
    pub op: MemoryParametersOp,
    /// The fact in one short sentence, with any date in full, or what to recall or forget.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl std::fmt::Debug for MemoryParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("MemoryParameters")
    }
}

/// 'update' changes only what you give.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum RoutinesParametersOp {
    #[serde(rename = "create")]
    Create,
    #[serde(rename = "run")]
    Run,
    #[serde(rename = "list")]
    List,
    #[serde(rename = "update")]
    Update,
    #[serde(rename = "delete")]
    Delete,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RoutinesParametersStep {
    /// Tool name, e.g. 'app_open'.
    pub action: String,
    /// Its parameters as JSON text, e.g. '{"name": "Outlook"}'.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parameters: Option<String>,
}

impl std::fmt::Debug for RoutinesParametersStep {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RoutinesParametersStep")
    }
}

/// Creates, runs, lists, changes and deletes named sets of actions.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RoutinesParameters {
    /// 'update' changes only what you give.
    pub op: RoutinesParametersOp,
    /// Name of the routine, or the phrase the user said to run it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// What the user can say to run it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phrases: Option<Vec<String>>,
    /// When it runs by itself: 'daily 09:00', 'weekdays 09:00', 'mon,thu 18:30', or once, like 2026-12-25T16:00. Not for actions that need approval.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule: Option<String>,
    /// The actions, in order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps: Option<Vec<RoutinesParametersStep>>,
}

impl std::fmt::Debug for RoutinesParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RoutinesParameters")
    }
}

/// Reports the state of the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PcStatusParameters {}

impl std::fmt::Debug for PcStatusParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PcStatusParameters")
    }
}

/// Explains what is slowing the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PcSlowParameters {}

impl std::fmt::Debug for PcSlowParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PcSlowParameters")
    }
}

/// Use 'screen' if the user does not say.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PhoneSendScreenshotParametersArea {
    #[serde(rename = "screen")]
    Screen,
    #[serde(rename = "window")]
    Window,
    #[serde(rename = "all_screens")]
    AllScreens,
}

/// Takes a screenshot and sends it to the user's phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PhoneSendScreenshotParameters {
    /// Use 'screen' if the user does not say.
    pub area: PhoneSendScreenshotParametersArea,
}

impl std::fmt::Debug for PhoneSendScreenshotParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PhoneSendScreenshotParameters")
    }
}

/// Sends a file to the user's phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PhoneSendFileParameters {
    /// Reference from files_find.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#ref: Option<String>,
    /// Full path, only if there is no ref.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl std::fmt::Debug for PhoneSendFileParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PhoneSendFileParameters")
    }
}

/// Begins a longer task, which the planner does.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartTaskParameters {
    /// The whole request in the user's own words.
    pub goal: String,
    /// How many steps you expect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_steps: Option<i64>,
    /// How many documents must be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub documents_to_read: Option<i64>,
    /// True if a file or email must be written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_writing: Option<bool>,
    /// True if facts must be found on the web.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_web_research: Option<bool>,
}

impl std::fmt::Debug for StartTaskParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StartTaskParameters")
    }
}

/// 'pause' keeps it for later: 'take a break with it', 'abhi rok do, baad mein karna'. 'stop' ends it for good, and it can't be carried on: 'cancel the task', 'rehne do, nahi chahiye'. 'progress' says how far it has got. 'answer' hands on an answer or a change.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TaskControlParametersOp {
    #[serde(rename = "pause")]
    Pause,
    #[serde(rename = "resume")]
    Resume,
    #[serde(rename = "stop")]
    Stop,
    #[serde(rename = "progress")]
    Progress,
    #[serde(rename = "answer")]
    Answer,
}

/// Pauses, resumes or stops a task, reports its progress, or hands on what the user says about it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskControlParameters {
    /// 'pause' keeps it for later: 'take a break with it', 'abhi rok do, baad mein karna'. 'stop' ends it for good, and it can't be carried on: 'cancel the task', 'rehne do, nahi chahiye'. 'progress' says how far it has got. 'answer' hands on an answer or a change.
    pub op: TaskControlParametersOp,
    /// For 'answer': what the user has said, in their own words. For 'stop', if there are several tasks: the title of the one that is meant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl std::fmt::Debug for TaskControlParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TaskControlParameters")
    }
}

/// Undoes the most recent file move, rename or delete.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UndoLastParameters {}

impl std::fmt::Debug for UndoLastParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("UndoLastParameters")
    }
}

/// What to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BeckonControlParametersOp {
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "switch_character")]
    SwitchCharacter,
    #[serde(rename = "quiet_mode")]
    QuietMode,
    #[serde(rename = "game_mode")]
    GameMode,
    #[serde(rename = "mute_microphone")]
    MuteMicrophone,
}

/// Page to open. Leave out for the main window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BeckonControlParametersPage {
    #[serde(rename = "talk")]
    Talk,
    #[serde(rename = "activity")]
    Activity,
    #[serde(rename = "memory")]
    Memory,
    #[serde(rename = "routines")]
    Routines,
    #[serde(rename = "reminders")]
    Reminders,
    #[serde(rename = "research")]
    Research,
    #[serde(rename = "settings")]
    Settings,
}

/// Who to switch to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BeckonControlParametersCharacter {
    #[serde(rename = "sterling")]
    Sterling,
    #[serde(rename = "vesper")]
    Vesper,
}

/// For quiet_mode and game_mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BeckonControlParametersState {
    #[serde(rename = "on")]
    On,
    #[serde(rename = "off")]
    Off,
}

/// Controls Beckon itself: its window and pages, character, quiet mode, game mode and microphone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BeckonControlParameters {
    /// What to do.
    pub op: BeckonControlParametersOp,
    /// Page to open. Leave out for the main window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<BeckonControlParametersPage>,
    /// Who to switch to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character: Option<BeckonControlParametersCharacter>,
    /// For quiet_mode and game_mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<BeckonControlParametersState>,
}

impl std::fmt::Debug for BeckonControlParameters {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("BeckonControlParameters")
    }
}

/// Version of the action list, which the app names in its first message.
pub const CATALOGUE_VERSION: i64 = 3;

/// How careful an action has to be (10.4). An action can turn out to be more dangerous than its tier says, and never less.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ActionTier {
    Everyday,
    Risky,
    Dangerous,
}

/// A request for an action, read from the "action" and the "parameters" of a message. An unknown action and unknown
/// parameters are errors.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", content = "parameters")]
pub enum ActionCall {
    #[serde(rename = "app.open")]
    AppOpen(AppOpenParameters),
    #[serde(rename = "app.close")]
    AppClose(AppCloseParameters),
    #[serde(rename = "app.switch")]
    AppSwitch(AppSwitchParameters),
    #[serde(rename = "app.minimise")]
    AppMinimise(AppMinimiseParameters),
    #[serde(rename = "system.volume")]
    SystemVolume(SystemVolumeParameters),
    #[serde(rename = "system.media")]
    SystemMedia(SystemMediaParameters),
    #[serde(rename = "system.brightness")]
    SystemBrightness(SystemBrightnessParameters),
    #[serde(rename = "system.bluetooth")]
    SystemBluetooth(SystemBluetoothParameters),
    #[serde(rename = "system.lock")]
    SystemLock(SystemLockParameters),
    #[serde(rename = "system.sleep")]
    SystemSleep(SystemSleepParameters),
    #[serde(rename = "system.power")]
    SystemPower(SystemPowerParameters),
    #[serde(rename = "system.screenshot")]
    SystemScreenshot(SystemScreenshotParameters),
    #[serde(rename = "files.find")]
    FilesFind(FilesFindParameters),
    #[serde(rename = "files.open")]
    FilesOpen(FilesOpenParameters),
    #[serde(rename = "files.new_folder")]
    FilesNewFolder(FilesNewFolderParameters),
    #[serde(rename = "files.move_rename")]
    FilesMoveRename(FilesMoveRenameParameters),
    #[serde(rename = "files.delete")]
    FilesDelete(FilesDeleteParameters),
    #[serde(rename = "files.read")]
    FilesRead(FilesReadParameters),
    #[serde(rename = "create.spreadsheet")]
    CreateSpreadsheet(CreateSpreadsheetParameters),
    #[serde(rename = "create.document")]
    CreateDocument(CreateDocumentParameters),
    #[serde(rename = "create.note")]
    CreateNote(CreateNoteParameters),
    #[serde(rename = "create.email_draft")]
    CreateEmailDraft(CreateEmailDraftParameters),
    #[serde(rename = "web.open")]
    WebOpen(WebOpenParameters),
    #[serde(rename = "web.search_play")]
    WebSearchPlay(WebSearchPlayParameters),
    #[serde(rename = "web.live_answer")]
    WebLiveAnswer(WebLiveAnswerParameters),
    #[serde(rename = "web.research_report")]
    WebResearchReport(WebResearchReportParameters),
    #[serde(rename = "screen.explain")]
    ScreenExplain(ScreenExplainParameters),
    #[serde(rename = "clipboard")]
    Clipboard(ClipboardParameters),
    #[serde(rename = "type_text")]
    TypeText(TypeTextParameters),
    #[serde(rename = "reminders")]
    Reminders(RemindersParameters),
    #[serde(rename = "memory")]
    Memory(MemoryParameters),
    #[serde(rename = "routines")]
    Routines(RoutinesParameters),
    #[serde(rename = "pc.status")]
    PcStatus(PcStatusParameters),
    #[serde(rename = "pc.slow")]
    PcSlow(PcSlowParameters),
    #[serde(rename = "phone.send_screenshot")]
    PhoneSendScreenshot(PhoneSendScreenshotParameters),
    #[serde(rename = "phone.send_file")]
    PhoneSendFile(PhoneSendFileParameters),
    #[serde(rename = "start_task")]
    StartTask(StartTaskParameters),
    #[serde(rename = "task.control")]
    TaskControl(TaskControlParameters),
    #[serde(rename = "undo_last")]
    UndoLast(UndoLastParameters),
    #[serde(rename = "beckon.control")]
    BeckonControl(BeckonControlParameters),
}

impl ActionCall {
    /// The id of the action.
    pub fn action(&self) -> &'static str {
        match self {
            Self::AppOpen(_) => "app.open",
            Self::AppClose(_) => "app.close",
            Self::AppSwitch(_) => "app.switch",
            Self::AppMinimise(_) => "app.minimise",
            Self::SystemVolume(_) => "system.volume",
            Self::SystemMedia(_) => "system.media",
            Self::SystemBrightness(_) => "system.brightness",
            Self::SystemBluetooth(_) => "system.bluetooth",
            Self::SystemLock(_) => "system.lock",
            Self::SystemSleep(_) => "system.sleep",
            Self::SystemPower(_) => "system.power",
            Self::SystemScreenshot(_) => "system.screenshot",
            Self::FilesFind(_) => "files.find",
            Self::FilesOpen(_) => "files.open",
            Self::FilesNewFolder(_) => "files.new_folder",
            Self::FilesMoveRename(_) => "files.move_rename",
            Self::FilesDelete(_) => "files.delete",
            Self::FilesRead(_) => "files.read",
            Self::CreateSpreadsheet(_) => "create.spreadsheet",
            Self::CreateDocument(_) => "create.document",
            Self::CreateNote(_) => "create.note",
            Self::CreateEmailDraft(_) => "create.email_draft",
            Self::WebOpen(_) => "web.open",
            Self::WebSearchPlay(_) => "web.search_play",
            Self::WebLiveAnswer(_) => "web.live_answer",
            Self::WebResearchReport(_) => "web.research_report",
            Self::ScreenExplain(_) => "screen.explain",
            Self::Clipboard(_) => "clipboard",
            Self::TypeText(_) => "type_text",
            Self::Reminders(_) => "reminders",
            Self::Memory(_) => "memory",
            Self::Routines(_) => "routines",
            Self::PcStatus(_) => "pc.status",
            Self::PcSlow(_) => "pc.slow",
            Self::PhoneSendScreenshot(_) => "phone.send_screenshot",
            Self::PhoneSendFile(_) => "phone.send_file",
            Self::StartTask(_) => "start_task",
            Self::TaskControl(_) => "task.control",
            Self::UndoLast(_) => "undo_last",
            Self::BeckonControl(_) => "beckon.control",
        }
    }

    /// The tier that the list gives this action.
    pub fn tier(&self) -> ActionTier {
        match self {
            Self::AppOpen(_) => ActionTier::Everyday,
            Self::AppClose(_) => ActionTier::Everyday,
            Self::AppSwitch(_) => ActionTier::Everyday,
            Self::AppMinimise(_) => ActionTier::Everyday,
            Self::SystemVolume(_) => ActionTier::Everyday,
            Self::SystemMedia(_) => ActionTier::Everyday,
            Self::SystemBrightness(_) => ActionTier::Everyday,
            Self::SystemBluetooth(_) => ActionTier::Everyday,
            Self::SystemLock(_) => ActionTier::Everyday,
            Self::SystemSleep(_) => ActionTier::Everyday,
            Self::SystemPower(_) => ActionTier::Risky,
            Self::SystemScreenshot(_) => ActionTier::Everyday,
            Self::FilesFind(_) => ActionTier::Everyday,
            Self::FilesOpen(_) => ActionTier::Everyday,
            Self::FilesNewFolder(_) => ActionTier::Everyday,
            Self::FilesMoveRename(_) => ActionTier::Risky,
            Self::FilesDelete(_) => ActionTier::Risky,
            Self::FilesRead(_) => ActionTier::Everyday,
            Self::CreateSpreadsheet(_) => ActionTier::Everyday,
            Self::CreateDocument(_) => ActionTier::Everyday,
            Self::CreateNote(_) => ActionTier::Everyday,
            Self::CreateEmailDraft(_) => ActionTier::Everyday,
            Self::WebOpen(_) => ActionTier::Everyday,
            Self::WebSearchPlay(_) => ActionTier::Everyday,
            Self::WebLiveAnswer(_) => ActionTier::Everyday,
            Self::WebResearchReport(_) => ActionTier::Everyday,
            Self::ScreenExplain(_) => ActionTier::Everyday,
            Self::Clipboard(_) => ActionTier::Everyday,
            Self::TypeText(_) => ActionTier::Everyday,
            Self::Reminders(_) => ActionTier::Everyday,
            Self::Memory(_) => ActionTier::Everyday,
            Self::Routines(_) => ActionTier::Everyday,
            Self::PcStatus(_) => ActionTier::Everyday,
            Self::PcSlow(_) => ActionTier::Everyday,
            Self::PhoneSendScreenshot(_) => ActionTier::Everyday,
            Self::PhoneSendFile(_) => ActionTier::Everyday,
            Self::StartTask(_) => ActionTier::Everyday,
            Self::TaskControl(_) => ActionTier::Everyday,
            Self::UndoLast(_) => ActionTier::Everyday,
            Self::BeckonControl(_) => ActionTier::Everyday,
        }
    }
}

impl std::fmt::Debug for ActionCall {
    /// Shows which action it is, and never its parameters (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.action())
    }
}

pub const ACTION_IDS: [&str; 40] = [
    "app.open",
    "app.close",
    "app.switch",
    "app.minimise",
    "system.volume",
    "system.media",
    "system.brightness",
    "system.bluetooth",
    "system.lock",
    "system.sleep",
    "system.power",
    "system.screenshot",
    "files.find",
    "files.open",
    "files.new_folder",
    "files.move_rename",
    "files.delete",
    "files.read",
    "create.spreadsheet",
    "create.document",
    "create.note",
    "create.email_draft",
    "web.open",
    "web.search_play",
    "web.live_answer",
    "web.research_report",
    "screen.explain",
    "clipboard",
    "type_text",
    "reminders",
    "memory",
    "routines",
    "pc.status",
    "pc.slow",
    "phone.send_screenshot",
    "phone.send_file",
    "start_task",
    "task.control",
    "undo_last",
    "beckon.control",
];
