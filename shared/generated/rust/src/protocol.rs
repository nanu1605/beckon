// Generated from shared/protocol by "npm run generate" in shared/. Do not edit.

use serde::{Deserialize, Serialize};

/// Every message has one of its own.
pub type MessageId = String;

/// Version of this protocol.
pub type Version = i64;

/// Date and time in UTC, such as 2026-12-26T09:30:00.000Z.
pub type Time = String;

/// Id of a user, device, conversation, task or other thing.
pub type Id = String;

/// Id of a conversation. It also stands in every frame of its sound, in 16 bytes, so it has to be a UUID.
pub type SessionId = String;

/// What the app runs on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Platform {
    #[serde(rename = "windows")]
    Windows,
    #[serde(rename = "android")]
    Android,
    #[serde(rename = "ios")]
    Ios,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// How sound is packed. pcm16 is plain sound with 16 bits, mono, in pieces of 20 ms. The user is sent with 16 kHz, and session.ready names the rate of the assistant.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Codec {
    #[serde(rename = "pcm16")]
    Pcm16,
    #[serde(rename = "opus")]
    Opus,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// Which turn of the conversation, counted by the app from 1. A turn is what the user says and the reply to it. 0 is what the assistant says by itself, such as a greeting.
pub type Turn = i64;

/// Who the assistant is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Character {
    #[serde(rename = "sterling")]
    Sterling,
    #[serde(rename = "vesper")]
    Vesper,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// What the orb shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum OrbState {
    #[serde(rename = "idle")]
    Idle,
    #[serde(rename = "listening")]
    Listening,
    #[serde(rename = "working")]
    Working,
    #[serde(rename = "speaking")]
    Speaking,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// How careful an action has to be (10.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Tier {
    #[serde(rename = "everyday")]
    Everyday,
    #[serde(rename = "risky")]
    Risky,
    #[serde(rename = "dangerous")]
    Dangerous,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// How an action ended (10.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ResultCode {
    #[serde(rename = "done")]
    Done,
    #[serde(rename = "not_found")]
    NotFound,
    #[serde(rename = "needs_choice")]
    NeedsChoice,
    #[serde(rename = "waiting_for_user")]
    WaitingForUser,
    #[serde(rename = "cancelled")]
    Cancelled,
    #[serde(rename = "denied")]
    Denied,
    #[serde(rename = "needs_admin")]
    NeedsAdmin,
    #[serde(rename = "not_supported")]
    NotSupported,
    #[serde(rename = "out_of_scope")]
    OutOfScope,
    #[serde(rename = "offline")]
    Offline,
    #[serde(rename = "timeout")]
    Timeout,
    #[serde(rename = "failed")]
    Failed,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// Id of an action in shared/actions/, such as app.open.
pub type ActionName = String;

/// Where a request came from. "app" is something that the user has clicked in the app itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Source {
    #[serde(rename = "voice")]
    Voice,
    #[serde(rename = "typed")]
    Typed,
    #[serde(rename = "phone")]
    Phone,
    #[serde(rename = "routine")]
    Routine,
    #[serde(rename = "task")]
    Task,
    #[serde(rename = "app")]
    App,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// What an action did (10.1). ok is true only for the code done.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActionResult {
    /// True only if it is done.
    pub ok: bool,
    pub code: ResultCode,
    /// One plain sentence for the model.
    pub summary: String,
    /// What the action found, such as the options to choose from.
    pub data: serde_json::Map<String, serde_json::Value>,
    /// Set if the action can be undone.
    pub undo_id: Option<String>,
}

impl std::fmt::Debug for ActionResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActionResult")
    }
}

/// What the user is asked to approve (10.4).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalQuestion {
    pub approval_id: Id,
    pub request_id: MessageId,
    pub action: ActionName,
    pub tier: Tier,
    /// One line in plain words, such as "Move 6 invoices from Downloads into Documents\Invoices?"
    pub question: String,
    /// The full list behind the question.
    pub details: Vec<String>,
    /// Whether "Always allow" may be offered.
    pub may_always_allow: bool,
    /// What "Always allow" would cover, in one line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub always_allow_covers: Option<String>,
    pub expires_at: Time,
}

impl std::fmt::Debug for ApprovalQuestion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApprovalQuestion")
    }
}

/// How a question about an approval ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ApprovalOutcome {
    #[serde(rename = "once")]
    Once,
    #[serde(rename = "always")]
    Always,
    #[serde(rename = "cancelled")]
    Cancelled,
    #[serde(rename = "timed_out")]
    TimedOut,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// What the user chose.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ApprovalAnswerAnswer {
    #[serde(rename = "once")]
    Once,
    #[serde(rename = "always")]
    Always,
    #[serde(rename = "cancel")]
    Cancel,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// The answer that the user gave on the phone. The proof shows the PC that it really came from the paired phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalAnswer {
    pub approval_id: Id,
    /// What the user chose.
    pub answer: ApprovalAnswerAnswer,
    /// Made with the secret of the pairing, which the server does not know.
    pub proof: String,
}

impl std::fmt::Debug for ApprovalAnswer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApprovalAnswer")
    }
}

/// Only on PCs with a battery.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Battery {
    /// How full it is.
    pub percent: i64,
    /// Whether it is being charged.
    pub charging: bool,
}

impl std::fmt::Debug for Battery {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Battery")
    }
}

/// How the PC is doing.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct PcStatus {
    /// Whether the PC is connected.
    pub online: bool,
    /// Whether Windows is locked.
    pub locked: bool,
    /// How busy the processor is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processor_percent: Option<i64>,
    /// How full the memory is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_percent: Option<i64>,
    /// How full the drive with Windows is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_percent: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery: Option<Battery>,
    /// Name of the app in front. Sent only when a conversation starts on the PC, never to the phone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub foreground_app: Option<String>,
    /// Whether text from a file, the screen or the clipboard is in play (10.4).
    pub untrusted_content: bool,
}

impl std::fmt::Debug for PcStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PcStatus")
    }
}

/// What the plan allows. The numbers are settings on the server.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Limits {
    /// Voice minutes a day.
    pub voice_minutes_a_day: i64,
    /// Typed messages a day.
    pub typed_messages_a_day: i64,
    /// Answers from the web a day.
    pub live_answers_a_day: i64,
    /// Complex tasks a day.
    pub complex_tasks_a_day: i64,
    /// Hard tasks a month.
    pub hard_tasks_a_month: i64,
}

impl std::fmt::Debug for Limits {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Limits")
    }
}

/// Which plan it is. none means that the trial or the plan has ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PlanId {
    #[serde(rename = "trial")]
    Trial,
    #[serde(rename = "standard")]
    Standard,
    #[serde(rename = "premium")]
    Premium,
    #[serde(rename = "none")]
    None,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// The plan of the account.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    /// Which plan it is. none means that the trial or the plan has ended.
    pub id: PlanId,
    /// The name to show, such as "Trial".
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ends_at: Option<Time>,
    pub limits: Limits,
}

impl std::fmt::Debug for Plan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Plan")
    }
}

/// Who is signed in.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct User {
    pub id: Id,
    /// The address of the account.
    pub email: String,
    /// First name, if known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// How the assistant addresses the user, such as "sir". Empty means not at all.
    pub address: String,
    pub character: Character,
}

impl std::fmt::Debug for User {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("User")
    }
}

/// What is left of the allowance.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    /// Seconds of voice left today.
    pub voice_seconds_left_today: i64,
    /// Seconds left from top-ups.
    pub top_up_seconds_left: i64,
    /// Typed messages left today.
    pub typed_messages_left_today: i64,
}

impl std::fmt::Debug for Usage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Usage")
    }
}

/// How far the step is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TaskStepState {
    #[serde(rename = "waiting")]
    Waiting,
    #[serde(rename = "running")]
    Running,
    #[serde(rename = "needs_approval")]
    NeedsApproval,
    #[serde(rename = "done")]
    Done,
    #[serde(rename = "skipped")]
    Skipped,
    #[serde(rename = "failed")]
    Failed,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// One step of a task.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskStep {
    /// Counted from 1.
    pub number: i64,
    /// What the step does.
    pub label: String,
    /// How far the step is.
    pub state: TaskStepState,
}

impl std::fmt::Debug for TaskStep {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TaskStep")
    }
}

/// Something that a task has made.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Created {
    /// The short name that the PC has given it.
    pub r#ref: String,
    /// Its name.
    pub name: String,
    /// Whether it is a folder.
    pub is_folder: bool,
}

impl std::fmt::Debug for Created {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Created")
    }
}

/// Where an answer comes from.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct WebSource {
    /// Name of the page.
    pub title: String,
    /// Its address.
    pub url: String,
}

impl std::fmt::Debug for WebSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WebSource")
    }
}

/// A button under an answer. It may only offer what the launch actions can do.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Suggestion {
    /// Text of the button.
    pub label: String,
    /// What the app sends as if the user had typed it.
    pub say: String,
}

impl std::fmt::Debug for Suggestion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Suggestion")
    }
}

/// What it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TransferKind {
    #[serde(rename = "screenshot")]
    Screenshot,
    #[serde(rename = "file")]
    File,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// A screenshot or a file on its way from the PC to the phone, encrypted with the secret of the pairing.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Transfer {
    pub transfer_id: Id,
    /// What it is.
    pub kind: TransferKind,
    /// Size of the encrypted data.
    pub size_bytes: i64,
    pub expires_at: Time,
}

impl std::fmt::Debug for Transfer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Transfer")
    }
}

/// How the PC is doing. The PC sends it every now and then, and the server passes it on to the phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct PcStatusMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub status: PcStatus,
}

impl std::fmt::Debug for PcStatusMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PcStatusMessage")
    }
}

/// Which device answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ApprovalResolvedAnsweredOn {
    #[serde(rename = "pc")]
    Pc,
    #[serde(rename = "phone")]
    Phone,
    #[serde(rename = "nobody")]
    Nobody,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// A question about an approval is settled. The PC says so, and the card on the phone closes.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalResolvedMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub approval_id: Id,
    pub outcome: ApprovalOutcome,
    /// Which device answered.
    pub answered_on: ApprovalResolvedAnsweredOn,
}

impl std::fmt::Debug for ApprovalResolvedMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApprovalResolvedMessage")
    }
}

/// The answer that the user gave on the phone. The server passes it on to the PC, which checks the proof.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalAnswerMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub answer: ApprovalAnswer,
}

impl std::fmt::Debug for ApprovalAnswerMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApprovalAnswerMessage")
    }
}

/// How Hindi is shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum HindiScript {
    #[serde(rename = "roman")]
    Roman,
    #[serde(rename = "devanagari")]
    Devanagari,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// How much of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Humour {
    #[serde(rename = "serious")]
    Serious,
    #[serde(rename = "light")]
    Light,
    #[serde(rename = "playful")]
    Playful,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// How the assistant greets when the app starts (7.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum GreetingMode {
    #[serde(rename = "spoken")]
    Spoken,
    #[serde(rename = "text")]
    Text,
    #[serde(rename = "off")]
    Off,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// Limits for the actions on the PC (10.3). The numbers are settings on the server. One from before the actions does not name them.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Acting {
    /// So many files can go to the Recycle Bin at once.
    pub delete_at_most: i64,
    /// A larger file is not read.
    pub read_megabytes: i64,
    /// So many pages, slides or sheets of a document are read.
    pub read_pages: i64,
    /// So many words of a document are read.
    pub read_words: i64,
    /// The longest side of a picture of the screen, in points.
    pub picture_side: i64,
    /// The same for a screen that is wider than 2560 points.
    pub large_picture_side: i64,
}

impl std::fmt::Debug for Acting {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Acting")
    }
}

/// How the app listens (7.7, 8.3). The numbers are settings on the server. One from before the voice does not name them.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Listening {
    /// So much silence ends what the user says.
    pub silence_ms: i64,
    /// So long the microphone stays open after a reply.
    pub follow_up_ms: i64,
}

impl std::fmt::Debug for Listening {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Listening")
    }
}

/// Settings of the user that are the same on all devices (13.6). An older server does not name all of them.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    pub character: Character,
    /// How the assistant addresses the user. Empty means not at all.
    pub address: String,
    /// First name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Such as Asia/Kolkata.
    pub time_zone: String,
    /// For the weather.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub city: Option<String>,
    pub humour: Humour,
    pub hindi_script: HindiScript,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting: Option<GreetingMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_length: Option<ReplyLength>,
    /// The first greeting of the day may speak of the weather, if the city is known (7.4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting_weather: Option<bool>,
    /// It may speak of one headline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting_news: Option<bool>,
    /// It may say that something about the PC needs attention.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting_pc: Option<bool>,
}

impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Settings")
    }
}

/// Which of the two.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ReminderKind {
    #[serde(rename = "reminder")]
    Reminder,
    #[serde(rename = "timer")]
    Timer,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// A reminder or a timer that the PC shows at its time, also without a connection (10.3).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct UpcomingReminder {
    pub reminder_id: Id,
    pub kind: ReminderKind,
    /// What it is about. Empty for a timer without a name.
    pub text: String,
    pub due_at: Time,
    /// How long from now, so that a wrong clock on the PC does not matter. Less than nothing if it is overdue.
    pub in_seconds: i64,
}

impl std::fmt::Debug for UpcomingReminder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("UpcomingReminder")
    }
}

/// One line of the page "Activity": something that the assistant has done, or was asked to do (10.4).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivityItem {
    /// Counts up. A higher one is newer.
    pub activity_id: i64,
    pub at: Time,
    pub source: Source,
    pub action: ActionName,
    /// What happened, in one plain sentence.
    pub summary: String,
    pub code: ResultCode,
    /// Set if it could be undone. The PC knows whether it still can.
    pub undo_id: Option<String>,
}

impl std::fmt::Debug for ActivityItem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActivityItem")
    }
}

/// How much the assistant says when nobody asks for more.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ReplyLength {
    #[serde(rename = "short")]
    Short,
    #[serde(rename = "normal")]
    Normal,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// How often a reminder comes again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Repeat {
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
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// The first message after connecting. From the PC and the phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct HelloMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub device_id: Id,
    /// Version of the app, such as 0.1.0.
    pub app_version: String,
    pub platform: Platform,
    /// What the app can send and play.
    pub codecs: Vec<Codec>,
    /// Version of the action list that the app knows.
    pub catalogue_version: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_message_id: Option<MessageId>,
}

impl std::fmt::Debug for HelloMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("HelloMessage")
    }
}

/// What started it. app_start means that the app has just been opened, and the assistant may greet. first_run means that the user has just finished setting the app up, so the assistant introduces itself. With announcement, the assistant says what "about" names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SessionStartTrigger {
    #[serde(rename = "hotkey")]
    Hotkey,
    #[serde(rename = "wake_word")]
    WakeWord,
    #[serde(rename = "orb")]
    Orb,
    #[serde(rename = "typed")]
    Typed,
    #[serde(rename = "phone")]
    Phone,
    #[serde(rename = "app_start")]
    AppStart,
    #[serde(rename = "announcement")]
    Announcement,
    #[serde(rename = "first_run")]
    FirstRun,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// A conversation begins.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionStartMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub session_id: SessionId,
    /// What started it. app_start means that the app has just been opened, and the assistant may greet. first_run means that the user has just finished setting the app up, so the assistant introduces itself. With announcement, the assistant says what "about" names.
    pub trigger: SessionStartTrigger,
    pub codec: Codec,
    /// True while the key is held to talk.
    pub push_to_talk: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<Id>,
}

impl std::fmt::Debug for SessionStartMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SessionStartMessage")
    }
}

/// The user has stopped speaking.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct SpeechEndMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub session_id: SessionId,
    pub turn: Turn,
    /// How long the last word is ago. 0 for a key that was let go.
    pub silence_ms: i64,
}

impl std::fmt::Debug for SpeechEndMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SpeechEndMessage")
    }
}

/// The user has typed something.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct TextInputMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<SessionId>,
    /// What was typed.
    pub text: String,
}

impl std::fmt::Debug for TextInputMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TextInputMessage")
    }
}

/// The user spoke over the assistant, or stopped it. The app has already fallen silent.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct InterruptMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub session_id: SessionId,
    pub turn: Turn,
    /// How much of the answer was heard.
    pub heard_ms: i64,
}

impl std::fmt::Debug for InterruptMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("InterruptMessage")
    }
}

/// A reply has been heard, and how long the user waited for it (8.8).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct TurnHeardMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub session_id: SessionId,
    pub turn: Turn,
    /// From the last word of the user to the first sound from the speakers.
    pub first_sound_ms: i64,
    /// From the last word of the user to the first sound of the answer itself, if something ready-made came before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer_ms: Option<i64>,
    /// How much of the reply was heard.
    pub heard_ms: i64,
    /// How often the reply got quieter for a moment because somebody seemed to speak, and nobody did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lowered: Option<i64>,
    /// How often it fell silent for that, and then went on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<i64>,
    /// How often there was nothing to hear in the middle of it, because its sound did not come in time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gaps: Option<i64>,
}

impl std::fmt::Debug for TurnHeardMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TurnHeardMessage")
    }
}

/// The user has closed the conversation.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionEndMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub session_id: SessionId,
}

impl std::fmt::Debug for SessionEndMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SessionEndMessage")
    }
}

/// What an action did. From the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActionResultMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub request_id: MessageId,
    pub result: ActionResult,
    /// How long the user had waited when it was done, from their last word on (8.8).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waited_ms: Option<i64>,
}

impl std::fmt::Debug for ActionResultMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActionResultMessage")
    }
}

/// How far a long action is. From the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActionProgressMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub request_id: MessageId,
    /// Done so far.
    pub done: i64,
    /// Of how many.
    pub total: i64,
}

impl std::fmt::Debug for ActionProgressMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActionProgressMessage")
    }
}

/// The PC needs an approval before it acts.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalOpenMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub approval: ApprovalQuestion,
}

impl std::fmt::Debug for ApprovalOpenMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApprovalOpenMessage")
    }
}

/// What to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TaskControlCommand {
    #[serde(rename = "pause")]
    Pause,
    #[serde(rename = "resume")]
    Resume,
    #[serde(rename = "stop")]
    Stop,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// The user pauses, continues or stops a task.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskControlMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub task_id: Id,
    /// What to do.
    pub command: TaskControlCommand,
}

impl std::fmt::Debug for TaskControlMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TaskControlMessage")
    }
}

/// Which one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum QuickActionControl {
    #[serde(rename = "lock")]
    Lock,
    #[serde(rename = "mute")]
    Mute,
    #[serde(rename = "unmute")]
    Unmute,
    #[serde(rename = "play_pause")]
    PlayPause,
    #[serde(rename = "screenshot")]
    Screenshot,
    #[serde(rename = "sleep")]
    Sleep,
    #[serde(rename = "get_file")]
    GetFile,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// One of the quick controls of the page "My PC" on the phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct QuickActionMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    /// Which one.
    pub control: QuickActionControl,
    /// The file, for get_file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl std::fmt::Debug for QuickActionMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("QuickActionMessage")
    }
}

/// The PC has uploaded something for the phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct TransferOfferMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub transfer: Transfer,
}

impl std::fmt::Debug for TransferOfferMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TransferOfferMessage")
    }
}

/// A sign of life.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct PingMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
}

impl std::fmt::Debug for PingMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PingMessage")
    }
}

/// The PC has shown a reminder or a timer, also if it had no connection then.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ReminderShownMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub reminder_id: Id,
    pub due_at: Time,
}

impl std::fmt::Debug for ReminderShownMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ReminderShownMessage")
    }
}

/// Which one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ReminderAnswerAnswer {
    #[serde(rename = "done")]
    Done,
    #[serde(rename = "snooze")]
    Snooze,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// The user has clicked a button of a reminder.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ReminderAnswerMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub reminder_id: Id,
    /// Which one.
    pub answer: ReminderAnswerAnswer,
    /// For snooze: how much later it comes again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minutes: Option<i64>,
}

impl std::fmt::Debug for ReminderAnswerMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ReminderAnswerMessage")
    }
}

/// Something that the user has done in the app itself, such as a click on "Undo". It becomes a line of the page "Activity".
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivityReportMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub action: ActionName,
    /// What happened, in one plain sentence.
    pub summary: String,
    pub code: ResultCode,
}

impl std::fmt::Debug for ActivityReportMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActivityReportMessage")
    }
}

/// What the apps send to the server
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
#[allow(clippy::large_enum_variant)]
pub enum AppToServer {
    #[serde(rename = "hello")]
    Hello(HelloMessage),
    #[serde(rename = "session.start")]
    SessionStart(SessionStartMessage),
    #[serde(rename = "speech.end")]
    SpeechEnd(SpeechEndMessage),
    #[serde(rename = "text.input")]
    TextInput(TextInputMessage),
    #[serde(rename = "interrupt")]
    Interrupt(InterruptMessage),
    #[serde(rename = "turn.heard")]
    TurnHeard(TurnHeardMessage),
    #[serde(rename = "session.end")]
    SessionEnd(SessionEndMessage),
    #[serde(rename = "action.result")]
    ActionResult(ActionResultMessage),
    #[serde(rename = "action.progress")]
    ActionProgress(ActionProgressMessage),
    #[serde(rename = "approval.open")]
    ApprovalOpen(ApprovalOpenMessage),
    #[serde(rename = "approval.resolved")]
    ApprovalResolved(ApprovalResolvedMessage),
    #[serde(rename = "approval.answer")]
    ApprovalAnswer(ApprovalAnswerMessage),
    #[serde(rename = "reminder.shown")]
    ReminderShown(ReminderShownMessage),
    #[serde(rename = "reminder.answer")]
    ReminderAnswer(ReminderAnswerMessage),
    #[serde(rename = "activity.report")]
    ActivityReport(ActivityReportMessage),
    #[serde(rename = "task.control")]
    TaskControl(TaskControlMessage),
    #[serde(rename = "quick.action")]
    QuickAction(QuickActionMessage),
    #[serde(rename = "pc.status")]
    PcStatus(PcStatusMessage),
    #[serde(rename = "transfer.offer")]
    TransferOffer(TransferOfferMessage),
    #[serde(rename = "ping")]
    Ping(PingMessage),
    /// A kind of message that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

impl AppToServer {
    /// The "type" of the message.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Hello(_) => "hello",
            Self::SessionStart(_) => "session.start",
            Self::SpeechEnd(_) => "speech.end",
            Self::TextInput(_) => "text.input",
            Self::Interrupt(_) => "interrupt",
            Self::TurnHeard(_) => "turn.heard",
            Self::SessionEnd(_) => "session.end",
            Self::ActionResult(_) => "action.result",
            Self::ActionProgress(_) => "action.progress",
            Self::ApprovalOpen(_) => "approval.open",
            Self::ApprovalResolved(_) => "approval.resolved",
            Self::ApprovalAnswer(_) => "approval.answer",
            Self::ReminderShown(_) => "reminder.shown",
            Self::ReminderAnswer(_) => "reminder.answer",
            Self::ActivityReport(_) => "activity.report",
            Self::TaskControl(_) => "task.control",
            Self::QuickAction(_) => "quick.action",
            Self::PcStatus(_) => "pc.status",
            Self::TransferOffer(_) => "transfer.offer",
            Self::Ping(_) => "ping",
            Self::Unknown => "unknown",
        }
    }

    /// The id of the message.
    pub fn id(&self) -> Option<&str> {
        match self {
            Self::Hello(m) => Some(&m.id),
            Self::SessionStart(m) => Some(&m.id),
            Self::SpeechEnd(m) => Some(&m.id),
            Self::TextInput(m) => Some(&m.id),
            Self::Interrupt(m) => Some(&m.id),
            Self::TurnHeard(m) => Some(&m.id),
            Self::SessionEnd(m) => Some(&m.id),
            Self::ActionResult(m) => Some(&m.id),
            Self::ActionProgress(m) => Some(&m.id),
            Self::ApprovalOpen(m) => Some(&m.id),
            Self::ApprovalResolved(m) => Some(&m.id),
            Self::ApprovalAnswer(m) => Some(&m.id),
            Self::ReminderShown(m) => Some(&m.id),
            Self::ReminderAnswer(m) => Some(&m.id),
            Self::ActivityReport(m) => Some(&m.id),
            Self::TaskControl(m) => Some(&m.id),
            Self::QuickAction(m) => Some(&m.id),
            Self::PcStatus(m) => Some(&m.id),
            Self::TransferOffer(m) => Some(&m.id),
            Self::Ping(m) => Some(&m.id),
            Self::Unknown => None,
        }
    }
}

impl std::fmt::Debug for AppToServer {
    /// Shows the kind and the id, and never the content (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}({})", self.kind(), self.id().unwrap_or("?"))
    }
}

/// The answer to hello.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct WelcomeMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub user: User,
    pub settings: Settings,
    pub plan: Plan,
    pub usage: Usage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listening: Option<Listening>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acting: Option<Acting>,
    /// Switches for features, set on the server.
    pub features: std::collections::BTreeMap<String, bool>,
    /// Older apps have to update.
    pub min_app_version: String,
    /// True if the messages missed since last_message_id follow.
    pub resumed: bool,
}

impl std::fmt::Debug for WelcomeMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WelcomeMessage")
    }
}

/// The voice is connected.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionReadyMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub session_id: SessionId,
    /// True while the replacement speaks.
    pub backup_voice: bool,
    /// How many samples a second the speech of the assistant has.
    pub speech_rate: i64,
}

impl std::fmt::Debug for SessionReadyMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SessionReadyMessage")
    }
}

/// Who says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CaptionWho {
    #[serde(rename = "user")]
    User,
    #[serde(rename = "assistant")]
    Assistant,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// What is being said, as text.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct CaptionMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub session_id: SessionId,
    pub turn: Turn,
    /// Who says it.
    pub who: CaptionWho,
    /// The words so far.
    pub text: String,
    /// True when nothing more comes.
    pub r#final: bool,
}

impl std::fmt::Debug for CaptionMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CaptionMessage")
    }
}

/// What the orb shows. Once a reply is complete, listening or idle follows with the number of its turn: no more sound comes for it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct StateMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<SessionId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<Turn>,
    pub state: OrbState,
}

impl std::fmt::Debug for StateMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StateMessage")
    }
}

/// Do this action. To the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActionRequestMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub action: ActionName,
    /// As described in shared/actions/. The PC checks them itself.
    pub parameters: serde_json::Map<String, serde_json::Value>,
    pub source: Source,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<Id>,
    /// Whether text from outside is in play in this conversation: from a web page, a file, the screen or the clipboard (10.4).
    pub untrusted_content: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<Id>,
    /// Why the user has to be asked first, although the action would not need it (17.2). The server can only demand it, and never waive it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub must_ask: Option<String>,
    /// A routine runs at its time, and nobody may be there. What needs an approval is not done then, and no card appears (10.4, rule 5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unattended: Option<bool>,
}

impl std::fmt::Debug for ActionRequestMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActionRequestMessage")
    }
}

/// Show this question. To the phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalRequestMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub approval: ApprovalQuestion,
}

impl std::fmt::Debug for ApprovalRequestMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApprovalRequestMessage")
    }
}

/// How the task is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TaskUpdateState {
    #[serde(rename = "running")]
    Running,
    #[serde(rename = "paused")]
    Paused,
    #[serde(rename = "needs_approval")]
    NeedsApproval,
    #[serde(rename = "waiting_for_answer")]
    WaitingForAnswer,
    #[serde(rename = "done")]
    Done,
    #[serde(rename = "stopped")]
    Stopped,
    #[serde(rename = "failed")]
    Failed,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// How far a task is.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskUpdateMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub task_id: Id,
    /// Title of the task.
    pub title: String,
    /// All steps.
    pub steps: Vec<TaskStep>,
    /// Counted from 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_step: Option<i64>,
    /// How the task is.
    pub state: TaskUpdateState,
    /// What there is to read beside the steps: what the user is asked, why the task waits, or what has come of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Files and folders that the task has made, the most important first. A click opens them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<Vec<Created>>,
    /// What of it can be undone, the last change first. To undo the task, all of them are undone in this order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_ids: Option<Vec<String>>,
}

impl std::fmt::Debug for TaskUpdateMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TaskUpdateMessage")
    }
}

/// An answer to read.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerPanelMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<SessionId>,
    /// The answer.
    pub text: String,
    /// Where it comes from.
    pub sources: Vec<WebSource>,
    /// Up to two buttons.
    pub suggestions: Vec<Suggestion>,
}

impl std::fmt::Debug for AnswerPanelMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AnswerPanelMessage")
    }
}

/// What is left of the allowance.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub usage: Usage,
}

impl std::fmt::Debug for UsageMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("UsageMessage")
    }
}

/// What it is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum NoticeKind {
    #[serde(rename = "backup_voice")]
    BackupVoice,
    #[serde(rename = "minutes_used_up")]
    MinutesUsedUp,
    #[serde(rename = "plan_ended")]
    PlanEnded,
    #[serde(rename = "moved_to_phone")]
    MovedToPhone,
    #[serde(rename = "signed_in_elsewhere")]
    SignedInElsewhere,
    #[serde(rename = "update_required")]
    UpdateRequired,
    #[serde(rename = "fair_use_limit")]
    FairUseLimit,
    #[serde(rename = "voice_down")]
    VoiceDown,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// Something the user should know.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct NoticeMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    /// What it is about.
    pub kind: NoticeKind,
    /// One or two plain sentences.
    pub text: String,
}

impl std::fmt::Debug for NoticeMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("NoticeMessage")
    }
}

/// A reminder or a timer is due. To the phone. The PC knows by itself, from reminders.upcoming.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ReminderFireMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub reminder_id: Id,
    pub kind: ReminderKind,
    /// What to say.
    pub text: String,
    pub due_at: Time,
}

impl std::fmt::Debug for ReminderFireMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ReminderFireMessage")
    }
}

/// Something is ready to be fetched. To the phone.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct TransferReadyMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub transfer: Transfer,
}

impl std::fmt::Debug for TransferReadyMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TransferReadyMessage")
    }
}

/// Something went wrong.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ErrorMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    /// For programs.
    pub code: String,
    /// For people: what went wrong, and what to do.
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<MessageId>,
}

impl std::fmt::Debug for ErrorMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ErrorMessage")
    }
}

/// The answer to ping.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct PongMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub about: MessageId,
}

impl std::fmt::Debug for PongMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PongMessage")
    }
}

/// The user does not want it any more, or nobody waits for it. What has not begun is not done: a question about an approval closes, and a countdown stops. To the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActionCancelMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    /// Left out for everything that waits for the user on this PC, also what the server does not know of, such as a question about a file that they have clicked on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<MessageId>,
}

impl std::fmt::Debug for ActionCancelMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActionCancelMessage")
    }
}

/// The assistant wants to say something by itself, such as how an action ended that the user has approved. The app begins a session for it when nobody is speaking, or never. To the PC.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct AnnounceMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub announcement_id: Id,
}

impl std::fmt::Debug for AnnounceMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AnnounceMessage")
    }
}

/// All reminders and timers of the next days, and those that were due and that nobody has seen. It takes the place of the list before.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct RemindersUpcomingMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    /// The next one first.
    pub reminders: Vec<UpcomingReminder>,
}

impl std::fmt::Debug for RemindersUpcomingMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RemindersUpcomingMessage")
    }
}

/// A new line for the page "Activity".
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivityAddedMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    pub item: ActivityItem,
}

impl std::fmt::Debug for ActivityAddedMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActivityAddedMessage")
    }
}

/// Which of their lists.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PersonalChangedWhat {
    #[serde(rename = "reminders")]
    Reminders,
    #[serde(rename = "memories")]
    Memories,
    #[serde(rename = "routines")]
    Routines,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// Something of the user is not as it was any more, for example because they have asked the assistant for it. A page that shows it asks for it again.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct PersonalChangedMessage {
    pub id: MessageId,
    pub v: Version,
    pub ts: Time,
    /// Which of their lists.
    pub what: PersonalChangedWhat,
}

impl std::fmt::Debug for PersonalChangedMessage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PersonalChangedMessage")
    }
}

/// What the server sends to the apps
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
#[allow(clippy::large_enum_variant)]
pub enum ServerToApp {
    #[serde(rename = "welcome")]
    Welcome(WelcomeMessage),
    #[serde(rename = "session.ready")]
    SessionReady(SessionReadyMessage),
    #[serde(rename = "caption")]
    Caption(CaptionMessage),
    #[serde(rename = "state")]
    State(StateMessage),
    #[serde(rename = "action.request")]
    ActionRequest(ActionRequestMessage),
    #[serde(rename = "action.cancel")]
    ActionCancel(ActionCancelMessage),
    #[serde(rename = "approval.request")]
    ApprovalRequest(ApprovalRequestMessage),
    #[serde(rename = "approval.resolved")]
    ApprovalResolved(ApprovalResolvedMessage),
    #[serde(rename = "approval.answer")]
    ApprovalAnswer(ApprovalAnswerMessage),
    #[serde(rename = "task.update")]
    TaskUpdate(TaskUpdateMessage),
    #[serde(rename = "answer.panel")]
    AnswerPanel(AnswerPanelMessage),
    #[serde(rename = "announce")]
    Announce(AnnounceMessage),
    #[serde(rename = "usage")]
    Usage(UsageMessage),
    #[serde(rename = "notice")]
    Notice(NoticeMessage),
    #[serde(rename = "reminder.fire")]
    ReminderFire(ReminderFireMessage),
    #[serde(rename = "reminders.upcoming")]
    RemindersUpcoming(RemindersUpcomingMessage),
    #[serde(rename = "activity.added")]
    ActivityAdded(ActivityAddedMessage),
    #[serde(rename = "personal.changed")]
    PersonalChanged(PersonalChangedMessage),
    #[serde(rename = "pc.status")]
    PcStatus(PcStatusMessage),
    #[serde(rename = "transfer.ready")]
    TransferReady(TransferReadyMessage),
    #[serde(rename = "error")]
    Error(ErrorMessage),
    #[serde(rename = "pong")]
    Pong(PongMessage),
    /// A kind of message that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

impl ServerToApp {
    /// The "type" of the message.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Welcome(_) => "welcome",
            Self::SessionReady(_) => "session.ready",
            Self::Caption(_) => "caption",
            Self::State(_) => "state",
            Self::ActionRequest(_) => "action.request",
            Self::ActionCancel(_) => "action.cancel",
            Self::ApprovalRequest(_) => "approval.request",
            Self::ApprovalResolved(_) => "approval.resolved",
            Self::ApprovalAnswer(_) => "approval.answer",
            Self::TaskUpdate(_) => "task.update",
            Self::AnswerPanel(_) => "answer.panel",
            Self::Announce(_) => "announce",
            Self::Usage(_) => "usage",
            Self::Notice(_) => "notice",
            Self::ReminderFire(_) => "reminder.fire",
            Self::RemindersUpcoming(_) => "reminders.upcoming",
            Self::ActivityAdded(_) => "activity.added",
            Self::PersonalChanged(_) => "personal.changed",
            Self::PcStatus(_) => "pc.status",
            Self::TransferReady(_) => "transfer.ready",
            Self::Error(_) => "error",
            Self::Pong(_) => "pong",
            Self::Unknown => "unknown",
        }
    }

    /// The id of the message.
    pub fn id(&self) -> Option<&str> {
        match self {
            Self::Welcome(m) => Some(&m.id),
            Self::SessionReady(m) => Some(&m.id),
            Self::Caption(m) => Some(&m.id),
            Self::State(m) => Some(&m.id),
            Self::ActionRequest(m) => Some(&m.id),
            Self::ActionCancel(m) => Some(&m.id),
            Self::ApprovalRequest(m) => Some(&m.id),
            Self::ApprovalResolved(m) => Some(&m.id),
            Self::ApprovalAnswer(m) => Some(&m.id),
            Self::TaskUpdate(m) => Some(&m.id),
            Self::AnswerPanel(m) => Some(&m.id),
            Self::Announce(m) => Some(&m.id),
            Self::Usage(m) => Some(&m.id),
            Self::Notice(m) => Some(&m.id),
            Self::ReminderFire(m) => Some(&m.id),
            Self::RemindersUpcoming(m) => Some(&m.id),
            Self::ActivityAdded(m) => Some(&m.id),
            Self::PersonalChanged(m) => Some(&m.id),
            Self::PcStatus(m) => Some(&m.id),
            Self::TransferReady(m) => Some(&m.id),
            Self::Error(m) => Some(&m.id),
            Self::Pong(m) => Some(&m.id),
            Self::Unknown => None,
        }
    }
}

impl std::fmt::Debug for ServerToApp {
    /// Shows the kind and the id, and never the content (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}({})", self.kind(), self.id().unwrap_or("?"))
    }
}

/// An account has one PC and one phone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum DeviceKind {
    #[serde(rename = "pc")]
    Pc,
    #[serde(rename = "phone")]
    Phone,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// The device that signs in.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct DeviceInfo {
    /// Made by the app when it is installed, so that the server knows the same device again.
    pub installation: String,
    pub kind: DeviceKind,
    pub platform: Platform,
    /// Name of the device, such as OFFICE-PC.
    pub name: String,
    /// Version of the app, such as 0.1.0.
    pub app_version: String,
}

impl std::fmt::Debug for DeviceInfo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DeviceInfo")
    }
}

/// POST /v1/auth/google. The app got the code from Google through the browser, and the server exchanges it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct GoogleSignIn {
    /// The code from Google.
    pub code: String,
    /// The secret half of PKCE.
    pub code_verifier: String,
    /// The address on which the app waited for the browser.
    pub redirect_uri: String,
    /// Google puts it into its answer, which ties the answer to this sign-in.
    pub nonce: String,
    pub device: DeviceInfo,
    /// The user has confirmed to be 18 or older (decision 0005). The server creates no account without it.
    pub adult_confirmed: bool,
}

impl std::fmt::Debug for GoogleSignIn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("GoogleSignIn")
    }
}

/// POST /v1/auth/email/start. Sends a code to the address.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct EmailStart {
    /// The address.
    pub email: String,
}

impl std::fmt::Debug for EmailStart {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("EmailStart")
    }
}

/// The code is on its way. The answer is the same whether the address has an account or not.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct EmailStarted {
    pub code_id: Id,
    /// How long the code can be used.
    pub expires_in_seconds: i64,
    /// When a new code can be asked for.
    pub resend_after_seconds: i64,
}

impl std::fmt::Debug for EmailStarted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("EmailStarted")
    }
}

/// POST /v1/auth/email/verify.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct EmailVerify {
    pub code_id: Id,
    /// The six digits from the email.
    pub code: String,
    pub device: DeviceInfo,
    /// The user has confirmed to be 18 or older (decision 0005). The server creates no account without it.
    pub adult_confirmed: bool,
}

impl std::fmt::Debug for EmailVerify {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("EmailVerify")
    }
}

/// What the app needs to stay signed in.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Tokens {
    /// Proves who asks. Valid for a few minutes.
    pub access_token: String,
    /// How long the access token is valid.
    pub expires_in_seconds: i64,
    /// Good for one new pair of tokens. The app keeps it in the safe place of the system.
    pub refresh_token: String,
}

impl std::fmt::Debug for Tokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Tokens")
    }
}

/// The device is signed in.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct SignedIn {
    pub tokens: Tokens,
    pub device_id: Id,
    pub user: User,
    /// True if the account was just created.
    pub new_account: bool,
}

impl std::fmt::Debug for SignedIn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SignedIn")
    }
}

/// The account already has another PC, or another phone. The app asks whether to move Beckon to this one (12.3).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct DeviceTaken {
    /// Goes back with POST /v1/devices if the user says yes.
    pub ticket: String,
    /// Name of the device that would be signed out.
    pub other_device: String,
    /// How often Beckon can still be moved in these 30 days.
    pub moves_left: i64,
}

impl std::fmt::Debug for DeviceTaken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DeviceTaken")
    }
}

/// POST /v1/devices. Moves Beckon to this device and signs the other one out.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct MoveDevice {
    /// From the answer "device_taken".
    pub ticket: String,
}

impl std::fmt::Debug for MoveDevice {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("MoveDevice")
    }
}

/// POST /v1/auth/refresh.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Refresh {
    /// The last one that the app got.
    pub refresh_token: String,
}

impl std::fmt::Debug for Refresh {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Refresh")
    }
}

/// PATCH /v1/me. Only what changes.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ChangeSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character: Option<Character>,
    /// How the assistant addresses the user. Empty means not at all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// First name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Such as Asia/Kolkata.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    /// For the weather.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub city: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub humour: Option<Humour>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hindi_script: Option<HindiScript>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting: Option<GreetingMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_length: Option<ReplyLength>,
    /// The first greeting of the day may speak of the weather, if the city is known (7.4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting_weather: Option<bool>,
    /// It may speak of one headline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting_news: Option<bool>,
    /// It may say that something about the PC needs attention.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub greeting_pc: Option<bool>,
}

impl std::fmt::Debug for ChangeSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ChangeSettings")
    }
}

/// GET /v1/me.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Me {
    pub user: User,
    pub plan: Plan,
    pub settings: Settings,
}

impl std::fmt::Debug for Me {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Me")
    }
}

/// A device of the account.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Device {
    pub id: Id,
    pub kind: DeviceKind,
    pub platform: Platform,
    /// Name of the device.
    pub name: String,
    /// Version of the app on it.
    pub app_version: String,
    pub last_seen_at: Time,
    /// True for the one that asks.
    pub this_device: bool,
}

impl std::fmt::Debug for Device {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Device")
    }
}

/// GET /v1/devices.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Devices {
    /// At most one PC and one phone.
    pub devices: Vec<Device>,
}

impl std::fmt::Debug for Devices {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Devices")
    }
}

/// GET /v1/app/config. What an app has to know before anybody has signed in.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct AppConfig {
    /// Older apps have to update.
    pub min_app_version: String,
    pub protocol_version: Version,
    /// Switches for features.
    pub features: std::collections::BTreeMap<String, bool>,
    /// Whether codes can be sent by email.
    pub email_sign_in: bool,
    /// Missing if signing in with Google is not set up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_client_id: Option<String>,
}

impl std::fmt::Debug for AppConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AppConfig")
    }
}

/// What went wrong.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Problem {
    /// For programs.
    pub code: String,
    /// For people: what went wrong, and what to do.
    pub message: String,
}

impl std::fmt::Debug for Problem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Problem")
    }
}

/// The body of every answer that is not a success.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ErrorAnswer {
    pub error: Problem,
}

impl std::fmt::Debug for ErrorAnswer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ErrorAnswer")
    }
}

/// GET /v1/activity?before=ID. The lines before this one, or the newest.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivityPage {
    /// The newest first.
    pub items: Vec<ActivityItem>,
    /// Whether there are older ones.
    pub more: bool,
}

impl std::fmt::Debug for ActivityPage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ActivityPage")
    }
}

/// Whether it is still to come.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ReminderState {
    #[serde(rename = "waiting")]
    Waiting,
    #[serde(rename = "done")]
    Done,
    #[serde(rename = "cancelled")]
    Cancelled,
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// A reminder or a timer on the page "Reminders" (13.4).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Reminder {
    pub id: Id,
    pub kind: ReminderKind,
    /// What it is about. Empty for a timer without a name.
    pub text: String,
    pub due_at: Time,
    /// Date and time by the clock of the user, such as 2026-12-25T16:00. The next time of one that comes again.
    pub when: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<Repeat>,
    /// Whether it is still to come.
    pub state: ReminderState,
    /// How long a timer runs in all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seconds: Option<i64>,
}

impl std::fmt::Debug for Reminder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Reminder")
    }
}

/// GET /v1/reminders.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct RemindersPage {
    /// Those that are still to come, the next one first.
    pub coming: Vec<Reminder>,
    /// Those of the last 30 days that have come, the newest first.
    pub past: Vec<Reminder>,
}

impl std::fmt::Debug for RemindersPage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RemindersPage")
    }
}

/// POST /v1/reminders. With "when" it is a reminder, and with "seconds" a timer.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct NewReminder {
    /// What it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Date and time by the clock of the user, such as 2026-12-25T16:00.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<Repeat>,
    /// How long the timer runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seconds: Option<i64>,
}

impl std::fmt::Debug for NewReminder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("NewReminder")
    }
}

/// How often it comes from now on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ChangeReminderRepeat {
    #[serde(rename = "never")]
    Never,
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
    /// A value that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

/// PATCH /v1/reminders/ID. Only what changes.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct ChangeReminder {
    /// What it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Date and time by the clock of the user, such as 2026-12-25T16:00.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
    /// How often it comes from now on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<ChangeReminderRepeat>,
    /// Puts it off by this much: from now on if it has come, and from its own time on if it is still to come.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snooze_minutes: Option<i64>,
}

impl std::fmt::Debug for ChangeReminder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ChangeReminder")
    }
}

/// Something that the assistant remembers about the user.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Fact {
    pub id: Id,
    /// In one short sentence.
    pub text: String,
    pub created_at: Time,
}

impl std::fmt::Debug for Fact {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Fact")
    }
}

/// GET /v1/memories.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct FactsPage {
    /// The newest first.
    pub facts: Vec<Fact>,
}

impl std::fmt::Debug for FactsPage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FactsPage")
    }
}

/// POST /v1/memories, and PATCH /v1/memories/ID.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct WriteFact {
    /// In one short sentence.
    pub text: String,
}

impl std::fmt::Debug for WriteFact {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WriteFact")
    }
}

/// One action of a routine.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct RoutineStep {
    pub action: ActionName,
    /// Its parameters, as the action list describes them.
    pub parameters: serde_json::Map<String, serde_json::Value>,
}

impl std::fmt::Debug for RoutineStep {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RoutineStep")
    }
}

/// A named set of actions (10.3).
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Routine {
    pub id: Id,
    /// Its name.
    pub name: String,
    /// What the user says to run it, besides its name.
    pub phrases: Vec<String>,
    /// What it does, one after another.
    pub steps: Vec<RoutineStep>,
    /// When it runs by itself: "daily 09:00", "weekdays 09:00", "mon,thu 18:30", or once at a date and time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_run: Option<Time>,
}

impl std::fmt::Debug for Routine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Routine")
    }
}

/// GET /v1/routines.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct RoutinesPage {
    /// By name.
    pub routines: Vec<Routine>,
}

impl std::fmt::Debug for RoutinesPage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RoutinesPage")
    }
}

/// POST /v1/routines, and PUT /v1/routines/ID.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct WriteRoutine {
    /// Its name.
    pub name: String,
    /// What the user says to run it, besides its name.
    pub phrases: Vec<String>,
    /// What it does, one after another.
    pub steps: Vec<RoutineStep>,
    /// When it runs by itself. Missing if it runs only when the user says so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule: Option<String>,
}

impl std::fmt::Debug for WriteRoutine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("WriteRoutine")
    }
}

/// POST /v1/routines/ID/run. If it waits for an approval or takes long, this says so, and the page "Activity" says later how it has ended.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct RoutineRan {
    /// Whether it has done what it is there for.
    pub ok: bool,
    /// What came of it, in one plain sentence.
    pub summary: String,
}

impl std::fmt::Debug for RoutineRan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RoutineRan")
    }
}

/// The answer to a sign-in.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
#[allow(clippy::large_enum_variant)]
pub enum SignInResult {
    #[serde(rename = "signed_in")]
    SignedIn(SignedIn),
    #[serde(rename = "device_taken")]
    DeviceTaken(DeviceTaken),
    /// A kind of message that this version does not know yet. It can be read, but never sent.
    #[serde(other, skip_serializing)]
    Unknown,
}

impl SignInResult {
    /// The "type" of the message.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::SignedIn(_) => "signed_in",
            Self::DeviceTaken(_) => "device_taken",
            Self::Unknown => "unknown",
        }
    }
}

impl std::fmt::Debug for SignInResult {
    /// Shows the kind, and never the content (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.kind())
    }
}

/// Version of the protocol. It goes up when an older app would misunderstand a message.
pub const PROTOCOL_VERSION: i64 = 1;
