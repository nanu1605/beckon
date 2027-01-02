// Generated from shared/protocol by "npm run generate" in shared/. Do not edit.

/** Every message has one of its own. */
export type MessageId = string;

/** Version of this protocol. */
export type Version = number;

/** Date and time in UTC, such as 2026-12-26T09:30:00.000Z. */
export type Time = string;

/** Id of a user, device, conversation, task or other thing. */
export type Id = string;

/** Id of a conversation. It also stands in every frame of its sound, in 16 bytes, so it has to be a UUID. */
export type SessionId = string;

/** What the app runs on. */
export type Platform = "windows" | "android" | "ios";

/** How sound is packed. pcm16 is plain sound with 16 bits, mono, in pieces of 20 ms. The user is sent with 16 kHz, and session.ready names the rate of the assistant. */
export type Codec = "pcm16" | "opus";

/** Which turn of the conversation, counted by the app from 1. A turn is what the user says and the reply to it. 0 is what the assistant says by itself, such as a greeting. */
export type Turn = number;

/** Who the assistant is. */
export type Character = "sterling" | "vesper";

/** What the orb shows. */
export type OrbState = "idle" | "listening" | "working" | "speaking";

/** How careful an action has to be (10.4). */
export type Tier = "everyday" | "risky" | "dangerous";

/** How an action ended (10.1). */
export type ResultCode = "done" | "not_found" | "needs_choice" | "waiting_for_user" | "cancelled" | "denied" | "needs_admin" | "not_supported" | "out_of_scope" | "offline" | "timeout" | "failed";

/** Id of an action in shared/actions/, such as app.open. */
export type ActionName = string;

/** Where a request came from. "app" is something that the user has clicked in the app itself. */
export type Source = "voice" | "typed" | "phone" | "routine" | "task" | "app";

/** What an action did (10.1). ok is true only for the code done. */
export interface ActionResult {
  /** True only if it is done. */
  ok: boolean;
  code: ResultCode;
  /** One plain sentence for the model. */
  summary: string;
  /** What the action found, such as the options to choose from. */
  data: Record<string, unknown>;
  /** Set if the action can be undone. */
  undo_id: string | null;
}

/** What the user is asked to approve (10.4). */
export interface ApprovalQuestion {
  approval_id: Id;
  request_id: MessageId;
  action: ActionName;
  tier: Tier;
  /** One line in plain words, such as "Move 6 invoices from Downloads into Documents\Invoices?" */
  question: string;
  /** The full list behind the question. */
  details: string[];
  /** Whether "Always allow" may be offered. */
  may_always_allow: boolean;
  /** What "Always allow" would cover, in one line. */
  always_allow_covers?: string;
  expires_at: Time;
}

/** How a question about an approval ended. */
export type ApprovalOutcome = "once" | "always" | "cancelled" | "timed_out";

/** What the user chose. */
export type ApprovalAnswerAnswer = "once" | "always" | "cancel";

/** The answer that the user gave on the phone. The proof shows the PC that it really came from the paired phone. */
export interface ApprovalAnswer {
  approval_id: Id;
  /** What the user chose. */
  answer: ApprovalAnswerAnswer;
  /** Made with the secret of the pairing, which the server does not know. */
  proof: string;
}

/** Only on PCs with a battery. */
export interface Battery {
  /** How full it is. */
  percent: number;
  /** Whether it is being charged. */
  charging: boolean;
}

/** How the PC is doing. */
export interface PcStatus {
  /** Whether the PC is connected. */
  online: boolean;
  /** Whether Windows is locked. */
  locked: boolean;
  /** How busy the processor is. */
  processor_percent?: number;
  /** How full the memory is. */
  memory_percent?: number;
  /** How full the drive with Windows is. */
  disk_percent?: number;
  battery?: Battery;
  /** Name of the app in front. Sent only when a conversation starts on the PC, never to the phone. */
  foreground_app?: string;
  /** Whether text from a file, the screen or the clipboard is in play (10.4). */
  untrusted_content: boolean;
}

/** What the plan allows. The numbers are settings on the server. */
export interface Limits {
  /** Voice minutes a day. */
  voice_minutes_a_day: number;
  /** Typed messages a day. */
  typed_messages_a_day: number;
  /** Answers from the web a day. */
  live_answers_a_day: number;
  /** Complex tasks a day. */
  complex_tasks_a_day: number;
  /** Hard tasks a month. */
  hard_tasks_a_month: number;
}

/** Which plan it is. none means that the trial or the plan has ended. */
export type PlanId = "trial" | "standard" | "premium" | "none";

/** The plan of the account. */
export interface Plan {
  /** Which plan it is. none means that the trial or the plan has ended. */
  id: PlanId;
  /** The name to show, such as "Trial". */
  name: string;
  ends_at?: Time;
  limits: Limits;
}

/** Who is signed in. */
export interface User {
  id: Id;
  /** The address of the account. */
  email: string;
  /** First name, if known. */
  name?: string;
  /** How the assistant addresses the user, such as "sir". Empty means not at all. */
  address: string;
  character: Character;
}

/** What is left of the allowance. */
export interface Usage {
  /** Seconds of voice left today. */
  voice_seconds_left_today: number;
  /** Seconds left from top-ups. */
  top_up_seconds_left: number;
  /** Typed messages left today. */
  typed_messages_left_today: number;
}

/** How far the step is. */
export type TaskStepState = "waiting" | "running" | "needs_approval" | "done" | "skipped" | "failed";

/** One step of a task. */
export interface TaskStep {
  /** Counted from 1. */
  number: number;
  /** What the step does. */
  label: string;
  /** How far the step is. */
  state: TaskStepState;
}

/** Something that a task has made. */
export interface Created {
  /** The short name that the PC has given it. */
  ref: string;
  /** Its name. */
  name: string;
  /** Whether it is a folder. */
  is_folder: boolean;
}

/** Where an answer comes from. */
export interface WebSource {
  /** Name of the page. */
  title: string;
  /** Its address. */
  url: string;
}

/** A button under an answer. It may only offer what the launch actions can do. */
export interface Suggestion {
  /** Text of the button. */
  label: string;
  /** What the app sends as if the user had typed it. */
  say: string;
}

/** What it is. */
export type TransferKind = "screenshot" | "file";

/** A screenshot or a file on its way from the PC to the phone, encrypted with the secret of the pairing. */
export interface Transfer {
  transfer_id: Id;
  /** What it is. */
  kind: TransferKind;
  /** Size of the encrypted data. */
  size_bytes: number;
  expires_at: Time;
}

/** How the PC is doing. The PC sends it every now and then, and the server passes it on to the phone. */
export interface PcStatusMessage {
  id: MessageId;
  type: "pc.status";
  v: Version;
  ts: Time;
  status: PcStatus;
}

/** Which device answered. */
export type ApprovalResolvedAnsweredOn = "pc" | "phone" | "nobody";

/** A question about an approval is settled. The PC says so, and the card on the phone closes. */
export interface ApprovalResolvedMessage {
  id: MessageId;
  type: "approval.resolved";
  v: Version;
  ts: Time;
  approval_id: Id;
  outcome: ApprovalOutcome;
  /** Which device answered. */
  answered_on: ApprovalResolvedAnsweredOn;
}

/** The answer that the user gave on the phone. The server passes it on to the PC, which checks the proof. */
export interface ApprovalAnswerMessage {
  id: MessageId;
  type: "approval.answer";
  v: Version;
  ts: Time;
  answer: ApprovalAnswer;
}

/** How Hindi is shown. */
export type HindiScript = "roman" | "devanagari";

/** How much of it. */
export type Humour = "serious" | "light" | "playful";

/** How the assistant greets when the app starts (7.4). */
export type GreetingMode = "spoken" | "text" | "off";

/** Limits for the actions on the PC (10.3). The numbers are settings on the server. One from before the actions does not name them. */
export interface Acting {
  /** So many files can go to the Recycle Bin at once. */
  delete_at_most: number;
  /** A larger file is not read. */
  read_megabytes: number;
  /** So many pages, slides or sheets of a document are read. */
  read_pages: number;
  /** So many words of a document are read. */
  read_words: number;
  /** The longest side of a picture of the screen, in points. */
  picture_side: number;
  /** The same for a screen that is wider than 2560 points. */
  large_picture_side: number;
}

/** How the app listens (7.7, 8.3). The numbers are settings on the server. One from before the voice does not name them. */
export interface Listening {
  /** So much silence ends what the user says. */
  silence_ms: number;
  /** So long the microphone stays open after a reply. */
  follow_up_ms: number;
}

/** Settings of the user that are the same on all devices (13.6). An older server does not name all of them. */
export interface Settings {
  character: Character;
  /** How the assistant addresses the user. Empty means not at all. */
  address: string;
  /** First name. */
  name?: string;
  /** Such as Asia/Kolkata. */
  time_zone: string;
  /** For the weather. */
  city?: string;
  humour: Humour;
  hindi_script: HindiScript;
  greeting?: GreetingMode;
  reply_length?: ReplyLength;
  /** The first greeting of the day may speak of the weather, if the city is known (7.4). */
  greeting_weather?: boolean;
  /** It may speak of one headline. */
  greeting_news?: boolean;
  /** It may say that something about the PC needs attention. */
  greeting_pc?: boolean;
}

/** Which of the two. */
export type ReminderKind = "reminder" | "timer";

/** A reminder or a timer that the PC shows at its time, also without a connection (10.3). */
export interface UpcomingReminder {
  reminder_id: Id;
  kind: ReminderKind;
  /** What it is about. Empty for a timer without a name. */
  text: string;
  due_at: Time;
  /** How long from now, so that a wrong clock on the PC does not matter. Less than nothing if it is overdue. */
  in_seconds: number;
}

/** One line of the page "Activity": something that the assistant has done, or was asked to do (10.4). */
export interface ActivityItem {
  /** Counts up. A higher one is newer. */
  activity_id: number;
  at: Time;
  source: Source;
  action: ActionName;
  /** What happened, in one plain sentence. */
  summary: string;
  code: ResultCode;
  /** Set if it could be undone. The PC knows whether it still can. */
  undo_id: string | null;
}

/** How much the assistant says when nobody asks for more. */
export type ReplyLength = "short" | "normal";

/** How often a reminder comes again. */
export type Repeat = "daily" | "weekdays" | "weekly" | "monthly" | "yearly";

/** The first message after connecting. From the PC and the phone. */
export interface HelloMessage {
  id: MessageId;
  type: "hello";
  v: Version;
  ts: Time;
  device_id: Id;
  /** Version of the app, such as 0.1.0. */
  app_version: string;
  platform: Platform;
  /** What the app can send and play. */
  codecs: Codec[];
  /** Version of the action list that the app knows. */
  catalogue_version: number;
  last_message_id?: MessageId;
}

/** What started it. app_start means that the app has just been opened, and the assistant may greet. first_run means that the user has just finished setting the app up, so the assistant introduces itself. With announcement, the assistant says what "about" names. */
export type SessionStartTrigger = "hotkey" | "wake_word" | "orb" | "typed" | "phone" | "app_start" | "announcement" | "first_run";

/** A conversation begins. */
export interface SessionStartMessage {
  id: MessageId;
  type: "session.start";
  v: Version;
  ts: Time;
  session_id: SessionId;
  /** What started it. app_start means that the app has just been opened, and the assistant may greet. first_run means that the user has just finished setting the app up, so the assistant introduces itself. With announcement, the assistant says what "about" names. */
  trigger: SessionStartTrigger;
  codec: Codec;
  /** True while the key is held to talk. */
  push_to_talk: boolean;
  about?: Id;
}

/** The user has stopped speaking. */
export interface SpeechEndMessage {
  id: MessageId;
  type: "speech.end";
  v: Version;
  ts: Time;
  session_id: SessionId;
  turn: Turn;
  /** How long the last word is ago. 0 for a key that was let go. */
  silence_ms: number;
}

/** The user has typed something. */
export interface TextInputMessage {
  id: MessageId;
  type: "text.input";
  v: Version;
  ts: Time;
  session_id?: SessionId;
  /** What was typed. */
  text: string;
}

/** The user spoke over the assistant, or stopped it. The app has already fallen silent. */
export interface InterruptMessage {
  id: MessageId;
  type: "interrupt";
  v: Version;
  ts: Time;
  session_id: SessionId;
  turn: Turn;
  /** How much of the answer was heard. */
  heard_ms: number;
}

/** A reply has been heard, and how long the user waited for it (8.8). */
export interface TurnHeardMessage {
  id: MessageId;
  type: "turn.heard";
  v: Version;
  ts: Time;
  session_id: SessionId;
  turn: Turn;
  /** From the last word of the user to the first sound from the speakers. */
  first_sound_ms: number;
  /** From the last word of the user to the first sound of the answer itself, if something ready-made came before it. */
  answer_ms?: number;
  /** How much of the reply was heard. */
  heard_ms: number;
  /** How often the reply got quieter for a moment because somebody seemed to speak, and nobody did. */
  lowered?: number;
  /** How often it fell silent for that, and then went on. */
  paused?: number;
  /** How often there was nothing to hear in the middle of it, because its sound did not come in time. */
  gaps?: number;
}

/** The user has closed the conversation. */
export interface SessionEndMessage {
  id: MessageId;
  type: "session.end";
  v: Version;
  ts: Time;
  session_id: SessionId;
}

/** What an action did. From the PC. */
export interface ActionResultMessage {
  id: MessageId;
  type: "action.result";
  v: Version;
  ts: Time;
  request_id: MessageId;
  result: ActionResult;
  /** How long the user had waited when it was done, from their last word on (8.8). */
  waited_ms?: number;
}

/** How far a long action is. From the PC. */
export interface ActionProgressMessage {
  id: MessageId;
  type: "action.progress";
  v: Version;
  ts: Time;
  request_id: MessageId;
  /** Done so far. */
  done: number;
  /** Of how many. */
  total: number;
}

/** The PC needs an approval before it acts. */
export interface ApprovalOpenMessage {
  id: MessageId;
  type: "approval.open";
  v: Version;
  ts: Time;
  approval: ApprovalQuestion;
}

/** What to do. */
export type TaskControlCommand = "pause" | "resume" | "stop";

/** The user pauses, continues or stops a task. */
export interface TaskControlMessage {
  id: MessageId;
  type: "task.control";
  v: Version;
  ts: Time;
  task_id: Id;
  /** What to do. */
  command: TaskControlCommand;
}

/** Which one. */
export type QuickActionControl = "lock" | "mute" | "unmute" | "play_pause" | "screenshot" | "sleep" | "get_file";

/** One of the quick controls of the page "My PC" on the phone. */
export interface QuickActionMessage {
  id: MessageId;
  type: "quick.action";
  v: Version;
  ts: Time;
  /** Which one. */
  control: QuickActionControl;
  /** The file, for get_file. */
  path?: string;
}

/** The PC has uploaded something for the phone. */
export interface TransferOfferMessage {
  id: MessageId;
  type: "transfer.offer";
  v: Version;
  ts: Time;
  transfer: Transfer;
}

/** A sign of life. */
export interface PingMessage {
  id: MessageId;
  type: "ping";
  v: Version;
  ts: Time;
}

/** The PC has shown a reminder or a timer, also if it had no connection then. */
export interface ReminderShownMessage {
  id: MessageId;
  type: "reminder.shown";
  v: Version;
  ts: Time;
  reminder_id: Id;
  due_at: Time;
}

/** Which one. */
export type ReminderAnswerAnswer = "done" | "snooze";

/** The user has clicked a button of a reminder. */
export interface ReminderAnswerMessage {
  id: MessageId;
  type: "reminder.answer";
  v: Version;
  ts: Time;
  reminder_id: Id;
  /** Which one. */
  answer: ReminderAnswerAnswer;
  /** For snooze: how much later it comes again. */
  minutes?: number;
}

/** Something that the user has done in the app itself, such as a click on "Undo". It becomes a line of the page "Activity". */
export interface ActivityReportMessage {
  id: MessageId;
  type: "activity.report";
  v: Version;
  ts: Time;
  action: ActionName;
  /** What happened, in one plain sentence. */
  summary: string;
  code: ResultCode;
}

/** What the apps send to the server */
export type AppToServer =
  | HelloMessage
  | SessionStartMessage
  | SpeechEndMessage
  | TextInputMessage
  | InterruptMessage
  | TurnHeardMessage
  | SessionEndMessage
  | ActionResultMessage
  | ActionProgressMessage
  | ApprovalOpenMessage
  | ApprovalResolvedMessage
  | ApprovalAnswerMessage
  | ReminderShownMessage
  | ReminderAnswerMessage
  | ActivityReportMessage
  | TaskControlMessage
  | QuickActionMessage
  | PcStatusMessage
  | TransferOfferMessage
  | PingMessage;

/** The answer to hello. */
export interface WelcomeMessage {
  id: MessageId;
  type: "welcome";
  v: Version;
  ts: Time;
  user: User;
  settings: Settings;
  plan: Plan;
  usage: Usage;
  listening?: Listening;
  acting?: Acting;
  /** Switches for features, set on the server. */
  features: Record<string, boolean>;
  /** Older apps have to update. */
  min_app_version: string;
  /** True if the messages missed since last_message_id follow. */
  resumed: boolean;
}

/** The voice is connected. */
export interface SessionReadyMessage {
  id: MessageId;
  type: "session.ready";
  v: Version;
  ts: Time;
  session_id: SessionId;
  /** True while the replacement speaks. */
  backup_voice: boolean;
  /** How many samples a second the speech of the assistant has. */
  speech_rate: number;
}

/** Who says it. */
export type CaptionWho = "user" | "assistant";

/** What is being said, as text. */
export interface CaptionMessage {
  id: MessageId;
  type: "caption";
  v: Version;
  ts: Time;
  session_id: SessionId;
  turn: Turn;
  /** Who says it. */
  who: CaptionWho;
  /** The words so far. */
  text: string;
  /** True when nothing more comes. */
  final: boolean;
}

/** What the orb shows. Once a reply is complete, listening or idle follows with the number of its turn: no more sound comes for it. */
export interface StateMessage {
  id: MessageId;
  type: "state";
  v: Version;
  ts: Time;
  session_id?: SessionId;
  turn?: Turn;
  state: OrbState;
}

/** Do this action. To the PC. */
export interface ActionRequestMessage {
  id: MessageId;
  type: "action.request";
  v: Version;
  ts: Time;
  action: ActionName;
  /** As described in shared/actions/. The PC checks them itself. */
  parameters: Record<string, unknown>;
  source: Source;
  task_id?: Id;
  /** Whether text from outside is in play in this conversation: from a web page, a file, the screen or the clipboard (10.4). */
  untrusted_content: boolean;
  conversation_id?: Id;
  /** Why the user has to be asked first, although the action would not need it (17.2). The server can only demand it, and never waive it. */
  must_ask?: string;
  /** A routine runs at its time, and nobody may be there. What needs an approval is not done then, and no card appears (10.4, rule 5). */
  unattended?: boolean;
}

/** Show this question. To the phone. */
export interface ApprovalRequestMessage {
  id: MessageId;
  type: "approval.request";
  v: Version;
  ts: Time;
  approval: ApprovalQuestion;
}

/** How the task is. */
export type TaskUpdateState = "running" | "paused" | "needs_approval" | "waiting_for_answer" | "done" | "stopped" | "failed";

/** How far a task is. */
export interface TaskUpdateMessage {
  id: MessageId;
  type: "task.update";
  v: Version;
  ts: Time;
  task_id: Id;
  /** Title of the task. */
  title: string;
  /** All steps. */
  steps: TaskStep[];
  /** Counted from 1. */
  current_step?: number;
  /** How the task is. */
  state: TaskUpdateState;
  /** What there is to read beside the steps: what the user is asked, why the task waits, or what has come of it. */
  text?: string;
  /** Files and folders that the task has made, the most important first. A click opens them. */
  created?: Created[];
  /** What of it can be undone, the last change first. To undo the task, all of them are undone in this order. */
  undo_ids?: string[];
}

/** An answer to read. */
export interface AnswerPanelMessage {
  id: MessageId;
  type: "answer.panel";
  v: Version;
  ts: Time;
  session_id?: SessionId;
  /** The answer. */
  text: string;
  /** Where it comes from. */
  sources: WebSource[];
  /** Up to two buttons. */
  suggestions: Suggestion[];
}

/** What is left of the allowance. */
export interface UsageMessage {
  id: MessageId;
  type: "usage";
  v: Version;
  ts: Time;
  usage: Usage;
}

/** What it is about. */
export type NoticeKind = "backup_voice" | "minutes_used_up" | "plan_ended" | "moved_to_phone" | "signed_in_elsewhere" | "update_required" | "fair_use_limit" | "voice_down";

/** Something the user should know. */
export interface NoticeMessage {
  id: MessageId;
  type: "notice";
  v: Version;
  ts: Time;
  /** What it is about. */
  kind: NoticeKind;
  /** One or two plain sentences. */
  text: string;
}

/** A reminder or a timer is due. To the phone. The PC knows by itself, from reminders.upcoming. */
export interface ReminderFireMessage {
  id: MessageId;
  type: "reminder.fire";
  v: Version;
  ts: Time;
  reminder_id: Id;
  kind: ReminderKind;
  /** What to say. */
  text: string;
  due_at: Time;
}

/** Something is ready to be fetched. To the phone. */
export interface TransferReadyMessage {
  id: MessageId;
  type: "transfer.ready";
  v: Version;
  ts: Time;
  transfer: Transfer;
}

/** Something went wrong. */
export interface ErrorMessage {
  id: MessageId;
  type: "error";
  v: Version;
  ts: Time;
  /** For programs. */
  code: string;
  /** For people: what went wrong, and what to do. */
  message: string;
  about?: MessageId;
}

/** The answer to ping. */
export interface PongMessage {
  id: MessageId;
  type: "pong";
  v: Version;
  ts: Time;
  about: MessageId;
}

/** The user does not want it any more, or nobody waits for it. What has not begun is not done: a question about an approval closes, and a countdown stops. To the PC. */
export interface ActionCancelMessage {
  id: MessageId;
  type: "action.cancel";
  v: Version;
  ts: Time;
  /** Left out for everything that waits for the user on this PC, also what the server does not know of, such as a question about a file that they have clicked on. */
  request_id?: MessageId;
}

/** The assistant wants to say something by itself, such as how an action ended that the user has approved. The app begins a session for it when nobody is speaking, or never. To the PC. */
export interface AnnounceMessage {
  id: MessageId;
  type: "announce";
  v: Version;
  ts: Time;
  announcement_id: Id;
}

/** All reminders and timers of the next days, and those that were due and that nobody has seen. It takes the place of the list before. */
export interface RemindersUpcomingMessage {
  id: MessageId;
  type: "reminders.upcoming";
  v: Version;
  ts: Time;
  /** The next one first. */
  reminders: UpcomingReminder[];
}

/** A new line for the page "Activity". */
export interface ActivityAddedMessage {
  id: MessageId;
  type: "activity.added";
  v: Version;
  ts: Time;
  item: ActivityItem;
}

/** Which of their lists. */
export type PersonalChangedWhat = "reminders" | "memories" | "routines";

/** Something of the user is not as it was any more, for example because they have asked the assistant for it. A page that shows it asks for it again. */
export interface PersonalChangedMessage {
  id: MessageId;
  type: "personal.changed";
  v: Version;
  ts: Time;
  /** Which of their lists. */
  what: PersonalChangedWhat;
}

/** What the server sends to the apps */
export type ServerToApp =
  | WelcomeMessage
  | SessionReadyMessage
  | CaptionMessage
  | StateMessage
  | ActionRequestMessage
  | ActionCancelMessage
  | ApprovalRequestMessage
  | ApprovalResolvedMessage
  | ApprovalAnswerMessage
  | TaskUpdateMessage
  | AnswerPanelMessage
  | AnnounceMessage
  | UsageMessage
  | NoticeMessage
  | ReminderFireMessage
  | RemindersUpcomingMessage
  | ActivityAddedMessage
  | PersonalChangedMessage
  | PcStatusMessage
  | TransferReadyMessage
  | ErrorMessage
  | PongMessage;

/** An account has one PC and one phone. */
export type DeviceKind = "pc" | "phone";

/** The device that signs in. */
export interface DeviceInfo {
  /** Made by the app when it is installed, so that the server knows the same device again. */
  installation: string;
  kind: DeviceKind;
  platform: Platform;
  /** Name of the device, such as OFFICE-PC. */
  name: string;
  /** Version of the app, such as 0.1.0. */
  app_version: string;
}

/** POST /v1/auth/google. The app got the code from Google through the browser, and the server exchanges it. */
export interface GoogleSignIn {
  /** The code from Google. */
  code: string;
  /** The secret half of PKCE. */
  code_verifier: string;
  /** The address on which the app waited for the browser. */
  redirect_uri: string;
  /** Google puts it into its answer, which ties the answer to this sign-in. */
  nonce: string;
  device: DeviceInfo;
  /** The user has confirmed to be 18 or older (decision 0005). The server creates no account without it. */
  adult_confirmed: boolean;
}

/** POST /v1/auth/email/start. Sends a code to the address. */
export interface EmailStart {
  /** The address. */
  email: string;
}

/** The code is on its way. The answer is the same whether the address has an account or not. */
export interface EmailStarted {
  code_id: Id;
  /** How long the code can be used. */
  expires_in_seconds: number;
  /** When a new code can be asked for. */
  resend_after_seconds: number;
}

/** POST /v1/auth/email/verify. */
export interface EmailVerify {
  code_id: Id;
  /** The six digits from the email. */
  code: string;
  device: DeviceInfo;
  /** The user has confirmed to be 18 or older (decision 0005). The server creates no account without it. */
  adult_confirmed: boolean;
}

/** What the app needs to stay signed in. */
export interface Tokens {
  /** Proves who asks. Valid for a few minutes. */
  access_token: string;
  /** How long the access token is valid. */
  expires_in_seconds: number;
  /** Good for one new pair of tokens. The app keeps it in the safe place of the system. */
  refresh_token: string;
}

/** The device is signed in. */
export interface SignedIn {
  type: "signed_in";
  tokens: Tokens;
  device_id: Id;
  user: User;
  /** True if the account was just created. */
  new_account: boolean;
}

/** The account already has another PC, or another phone. The app asks whether to move Beckon to this one (12.3). */
export interface DeviceTaken {
  type: "device_taken";
  /** Goes back with POST /v1/devices if the user says yes. */
  ticket: string;
  /** Name of the device that would be signed out. */
  other_device: string;
  /** How often Beckon can still be moved in these 30 days. */
  moves_left: number;
}

/** POST /v1/devices. Moves Beckon to this device and signs the other one out. */
export interface MoveDevice {
  /** From the answer "device_taken". */
  ticket: string;
}

/** POST /v1/auth/refresh. */
export interface Refresh {
  /** The last one that the app got. */
  refresh_token: string;
}

/** PATCH /v1/me. Only what changes. */
export interface ChangeSettings {
  character?: Character;
  /** How the assistant addresses the user. Empty means not at all. */
  address?: string;
  /** First name. */
  name?: string;
  /** Such as Asia/Kolkata. */
  time_zone?: string;
  /** For the weather. */
  city?: string;
  humour?: Humour;
  hindi_script?: HindiScript;
  greeting?: GreetingMode;
  reply_length?: ReplyLength;
  /** The first greeting of the day may speak of the weather, if the city is known (7.4). */
  greeting_weather?: boolean;
  /** It may speak of one headline. */
  greeting_news?: boolean;
  /** It may say that something about the PC needs attention. */
  greeting_pc?: boolean;
}

/** GET /v1/me. */
export interface Me {
  user: User;
  plan: Plan;
  settings: Settings;
}

/** A device of the account. */
export interface Device {
  id: Id;
  kind: DeviceKind;
  platform: Platform;
  /** Name of the device. */
  name: string;
  /** Version of the app on it. */
  app_version: string;
  last_seen_at: Time;
  /** True for the one that asks. */
  this_device: boolean;
}

/** GET /v1/devices. */
export interface Devices {
  /** At most one PC and one phone. */
  devices: Device[];
}

/** GET /v1/app/config. What an app has to know before anybody has signed in. */
export interface AppConfig {
  /** Older apps have to update. */
  min_app_version: string;
  protocol_version: Version;
  /** Switches for features. */
  features: Record<string, boolean>;
  /** Whether codes can be sent by email. */
  email_sign_in: boolean;
  /** Missing if signing in with Google is not set up. */
  google_client_id?: string;
}

/** What went wrong. */
export interface Problem {
  /** For programs. */
  code: string;
  /** For people: what went wrong, and what to do. */
  message: string;
}

/** The body of every answer that is not a success. */
export interface ErrorAnswer {
  error: Problem;
}

/** GET /v1/activity?before=ID. The lines before this one, or the newest. */
export interface ActivityPage {
  /** The newest first. */
  items: ActivityItem[];
  /** Whether there are older ones. */
  more: boolean;
}

/** Whether it is still to come. */
export type ReminderState = "waiting" | "done" | "cancelled";

/** A reminder or a timer on the page "Reminders" (13.4). */
export interface Reminder {
  id: Id;
  kind: ReminderKind;
  /** What it is about. Empty for a timer without a name. */
  text: string;
  due_at: Time;
  /** Date and time by the clock of the user, such as 2026-12-25T16:00. The next time of one that comes again. */
  when: string;
  repeat?: Repeat;
  /** Whether it is still to come. */
  state: ReminderState;
  /** How long a timer runs in all. */
  seconds?: number;
}

/** GET /v1/reminders. */
export interface RemindersPage {
  /** Those that are still to come, the next one first. */
  coming: Reminder[];
  /** Those of the last 30 days that have come, the newest first. */
  past: Reminder[];
}

/** POST /v1/reminders. With "when" it is a reminder, and with "seconds" a timer. */
export interface NewReminder {
  /** What it is about. */
  text?: string;
  /** Date and time by the clock of the user, such as 2026-12-25T16:00. */
  when?: string;
  repeat?: Repeat;
  /** How long the timer runs. */
  seconds?: number;
}

/** How often it comes from now on. */
export type ChangeReminderRepeat = "never" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly";

/** PATCH /v1/reminders/ID. Only what changes. */
export interface ChangeReminder {
  /** What it is about. */
  text?: string;
  /** Date and time by the clock of the user, such as 2026-12-25T16:00. */
  when?: string;
  /** How often it comes from now on. */
  repeat?: ChangeReminderRepeat;
  /** Puts it off by this much: from now on if it has come, and from its own time on if it is still to come. */
  snooze_minutes?: number;
}

/** Something that the assistant remembers about the user. */
export interface Fact {
  id: Id;
  /** In one short sentence. */
  text: string;
  created_at: Time;
}

/** GET /v1/memories. */
export interface FactsPage {
  /** The newest first. */
  facts: Fact[];
}

/** POST /v1/memories, and PATCH /v1/memories/ID. */
export interface WriteFact {
  /** In one short sentence. */
  text: string;
}

/** One action of a routine. */
export interface RoutineStep {
  action: ActionName;
  /** Its parameters, as the action list describes them. */
  parameters: Record<string, unknown>;
}

/** A named set of actions (10.3). */
export interface Routine {
  id: Id;
  /** Its name. */
  name: string;
  /** What the user says to run it, besides its name. */
  phrases: string[];
  /** What it does, one after another. */
  steps: RoutineStep[];
  /** When it runs by itself: "daily 09:00", "weekdays 09:00", "mon,thu 18:30", or once at a date and time. */
  schedule?: string;
  next_run?: Time;
}

/** GET /v1/routines. */
export interface RoutinesPage {
  /** By name. */
  routines: Routine[];
}

/** POST /v1/routines, and PUT /v1/routines/ID. */
export interface WriteRoutine {
  /** Its name. */
  name: string;
  /** What the user says to run it, besides its name. */
  phrases: string[];
  /** What it does, one after another. */
  steps: RoutineStep[];
  /** When it runs by itself. Missing if it runs only when the user says so. */
  schedule?: string;
}

/** POST /v1/routines/ID/run. If it waits for an approval or takes long, this says so, and the page "Activity" says later how it has ended. */
export interface RoutineRan {
  /** Whether it has done what it is there for. */
  ok: boolean;
  /** What came of it, in one plain sentence. */
  summary: string;
}

/** The answer to a sign-in. */
export type SignInResult =
  | SignedIn
  | DeviceTaken;

/** Version of the protocol. It goes up when an older app would misunderstand a message. */
export const PROTOCOL_VERSION = 1;
