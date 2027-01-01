// Generated from shared/actions by "npm run generate" in shared/. Do not edit.

/** Opens an app, optionally with a file or web address. */
export interface AppOpenParameters {
  /** App name as the user said it, e.g. 'Chrome', 'VS Code'. */
  name: string;
  /** Optional file reference or web address to open in the app. */
  target?: string;
  /** True to open another window if the app is already running. */
  new_window?: boolean;
}

/** Closes an app or the current window. */
export interface AppCloseParameters {
  /** App name, or 'this' for the window in use. */
  name: string;
  /** True to close every window of the app. */
  all_windows?: boolean;
}

/** Only if no app is named. */
export type AppSwitchParametersDirection = "next" | "previous";

/** Brings an app to the front. */
export interface AppSwitchParameters {
  /** App name. */
  name?: string;
  /** Only if no app is named. */
  direction?: AppSwitchParametersDirection;
}

/** 'restore' is back to normal size. */
export type AppMinimiseParametersState = "minimise" | "maximise" | "restore";

/** Minimises, maximises or restores a window, or shows the desktop. */
export interface AppMinimiseParameters {
  /** 'this' for the window in use, an app name, or 'all'. 'all' with 'minimise' shows the desktop. */
  target: string;
  /** 'restore' is back to normal size. */
  state: AppMinimiseParametersState;
}

/** Sets, raises, lowers or mutes the volume. */
export interface SystemVolumeParameters {
  /** New volume in percent. */
  level?: number;
  /** Percent to raise it by, negative to lower, e.g. -10 for 'thoda kam karo'. */
  change?: number;
  /** True to mute, false to unmute. */
  mute?: boolean;
}

/** 'play' carries on what was paused. */
export type SystemMediaParametersCommand = "play" | "pause" | "next" | "previous" | "stop";

/** Plays, pauses, stops or skips what is already playing. */
export interface SystemMediaParameters {
  /** 'play' carries on what was paused. */
  command: SystemMediaParametersCommand;
}

/** Sets or changes the screen brightness. */
export interface SystemBrightnessParameters {
  /** New brightness in percent. */
  level?: number;
  /** Percent to raise it by, negative to lower, e.g. 10 for 'thoda badhao'. */
  change?: number;
}

/** On or off. */
export type SystemBluetoothParametersState = "on" | "off";

/** Turns Bluetooth on or off. */
export interface SystemBluetoothParameters {
  /** On or off. */
  state: SystemBluetoothParametersState;
}

/** Locks the PC. */
export interface SystemLockParameters {
}

/** Puts the PC to sleep. */
export interface SystemSleepParameters {
}

/** Shut down, or restart. */
export type SystemPowerParametersMode = "shutdown" | "restart";

/** Shuts down or restarts the PC. */
export interface SystemPowerParameters {
  /** Shut down, or restart. */
  mode: SystemPowerParametersMode;
}

/** Use 'screen' if the user does not say. */
export type SystemScreenshotParametersArea = "screen" | "window" | "all_screens";

/** Takes a screenshot and saves it on the PC. */
export interface SystemScreenshotParameters {
  /** Use 'screen' if the user does not say. */
  area: SystemScreenshotParametersArea;
}

/** What to look for. */
export type FilesFindParametersKind = "document" | "spreadsheet" | "pdf" | "image" | "video" | "audio" | "folder" | "any";

/** Leave out for the best match first. */
export type FilesFindParametersSort = "newest" | "oldest" | "largest" | "name";

/** Finds files or folders. */
export interface FilesFindParameters {
  /** Words from the name, or a file ending like '.zip' or '.pptx'. Leave out if the user gave none: 'recent', 'latest' and 'downloaded' are no names. */
  query?: string;
  /** What to look for. */
  kind?: FilesFindParametersKind;
  /** When it was saved or changed: 'today', 'yesterday', 'this week', or a date range like '2026-12-01..2026-12-07'. Leave out for 'recently' and 'latest', and sort by newest. */
  when?: string;
  /** 'downloads', 'desktop', 'documents', 'pictures', or another folder by name or reference. Leave out to search everywhere. */
  where?: string;
  /** Leave out for the best match first. */
  sort?: FilesFindParametersSort;
  /** Default 5. Give more when the user means all of them. */
  limit?: number;
}

/** Opens a file or folder, or shows it in File Explorer. */
export interface FilesOpenParameters {
  /** Reference from files_find. */
  ref?: string;
  /** Full path, or a folder such as 'downloads', only if there is no ref. */
  path?: string;
  /** True to show it in File Explorer instead. */
  reveal?: boolean;
}

/** Creates a folder. */
export interface FilesNewFolderParameters {
  /** Folder to make it in, e.g. 'desktop'. */
  parent: string;
  /** Name of the new folder. */
  name: string;
}

/** 'folder' to move it there, 'name' to rename it. */
export type FilesMoveRenameParametersItemToIs = "folder" | "name";

export interface FilesMoveRenameParametersItem {
  /** A file reference from files_find. */
  from: string;
  /** Destination folder or new name. The app finds a folder by its name, such as 'Bills', so do not look for it first. */
  to: string;
  /** 'folder' to move it there, 'name' to rename it. */
  to_is: FilesMoveRenameParametersItemToIs;
}

/** Moves or renames files and folders. */
export interface FilesMoveRenameParameters {
  /** Everything to move or rename. */
  items: FilesMoveRenameParametersItem[];
}

/** Sends files to the Recycle Bin. */
export interface FilesDeleteParameters {
  /** File references from files_find, at most 200. */
  items: string[];
}

/** Reads the text of a document so the assistant can answer, summarise or use it. */
export interface FilesReadParameters {
  /** Reference from files_find. */
  ref?: string;
  /** Full path, only if there is no ref. */
  path?: string;
}

export interface CreateSpreadsheetParametersSheetFormula {
  /** E.g. 'D2'. */
  cell: string;
  /** E.g. '=B2*C2'. */
  formula: string;
}

export interface CreateSpreadsheetParametersSheet {
  /** Sheet name. */
  name: string;
  /** Column headings, shown in row 1. */
  columns: string[];
  /** Rows from row 2 down, cells in column order. Numbers as plain digits like 1250.50, dates like 2026-12-25. */
  rows: Array<string[]>;
  /** Cells worked out by a formula. */
  formulas?: CreateSpreadsheetParametersSheetFormula[];
  /** Excel format of each column, in order, e.g. '#,##0.00', or '' for text. */
  number_formats?: string[];
  /** Headings of the columns to add up in a last row, e.g. 'Amount'. */
  totals_row?: string[];
  /** True to keep the headings in view when scrolling. */
  frozen_header?: boolean;
}

/** Makes an Excel file. */
export interface CreateSpreadsheetParameters {
  /** Title of the file. */
  title: string;
  /** One or more sheets. */
  sheets: CreateSpreadsheetParametersSheet[];
  /** Folder to save in. Leave out for Documents\Beckon. */
  save_to?: string;
  /** True to open it when it is ready. */
  open_after?: boolean;
}

/** 'docx' is Word. Use it unless the user asks for PDF. */
export type CreateDocumentParametersFormat = "docx" | "pdf";

/** What this block is. */
export type CreateDocumentParametersBlockKind = "heading" | "paragraph" | "bullet_list" | "numbered_list" | "table" | "page_break" | "sources";

export interface CreateDocumentParametersBlock {
  /** What this block is. */
  kind: CreateDocumentParametersBlockKind;
  /** For a heading or paragraph. */
  text?: string;
  /** For a list or sources, one entry each. Give a source as its name and link. */
  items?: string[];
  /** For a table, rows of cells with the headings first. */
  rows?: Array<string[]>;
}

/** Makes a Word or PDF document. */
export interface CreateDocumentParameters {
  /** 'docx' is Word. Use it unless the user asks for PDF. */
  format: CreateDocumentParametersFormat;
  /** Title of the document. */
  title: string;
  /** The content, in order. */
  blocks: CreateDocumentParametersBlock[];
  /** Folder to save in. Leave out for Documents\Beckon. */
  save_to?: string;
  /** True to open it when it is ready. */
  open_after?: boolean;
}

/** Saves a quick note, or adds to an existing one. */
export interface CreateNoteParameters {
  /** Short title for a new note. Make one up if the user gives none. */
  title?: string;
  /** What to write down. */
  text: string;
  /** Title of an existing note to add to. */
  append_to?: string;
}

/** Opens a ready-written email in the user's mail app. It never sends. */
export interface CreateEmailDraftParameters {
  /** Email addresses. If you do not know one, give the person's name. Never guess an address. */
  to?: string[];
  /** People to copy in, given the same way. */
  cc?: string[];
  /** Subject line. */
  subject: string;
  /** The full email, as plain text. */
  body: string;
  /** File references from files_find. */
  attachments?: string[];
}

/** Opens a website. */
export interface WebOpenParameters {
  /** Full web address, only as the user has said it or as it stands in a result. Never one that you remember. */
  url?: string;
  /** Name of the site, in all other cases. */
  site?: string;
}

/** If the user does not say, use 'web' to search and 'youtube' to play. */
export type WebSearchPlayParametersWhere = "web" | "youtube" | "youtube_music" | "spotify" | "maps" | "images";

/** Searches the web, YouTube and other places, or plays something. */
export interface WebSearchPlayParameters {
  /** What to search for or play. */
  query: string;
  /** If the user does not say, use 'web' to search and 'youtube' to play. */
  where: WebSearchPlayParametersWhere;
  /** True to start playing it, false to only show results. */
  play: boolean;
}

/** Answers a question that needs current information. */
export interface WebLiveAnswerParameters {
  /** The full question, with the city or date where it matters. */
  question: string;
}

/** 'quick' is about 5 sources, 'full' up to 12. Use 'quick' unless the user wants depth. */
export type WebResearchReportParametersDepth = "quick" | "full";

/** 'docx' is Word. Use it unless the user asks for PDF. */
export type WebResearchReportParametersFormat = "docx" | "pdf";

/** Researches a topic and writes a report with sources. */
export interface WebResearchReportParameters {
  /** What to research, with any limits the user gave, such as a budget. */
  topic: string;
  /** 'quick' is about 5 sources, 'full' up to 12. Use 'quick' unless the user wants depth. */
  depth: WebResearchReportParametersDepth;
  /** 'docx' is Word. Use it unless the user asks for PDF. */
  format: WebResearchReportParametersFormat;
}

/** Use 'screen' unless the user means one window. */
export type ScreenExplainParametersArea = "active_window" | "screen";

/** Looks at the screen and answers a question about it. */
export interface ScreenExplainParameters {
  /** What the user wants to know, in their words. */
  question?: string;
  /** Use 'screen' unless the user means one window. */
  area: ScreenExplainParametersArea;
}

/** Read what was copied, or write new text. */
export type ClipboardParametersOp = "read" | "write";

/** Reads the copied text, or puts text on the clipboard. */
export interface ClipboardParameters {
  /** Read what was copied, or write new text. */
  op: ClipboardParametersOp;
  /** The text to copy, for 'write', up to 20,000 characters. */
  text?: string;
}

/** Types what the user says into the app they are using. */
export interface TypeTextParameters {
  /** Exactly what to type, up to 5,000 characters per call. */
  text: string;
  /** True only if the user says to press Enter. */
  press_enter?: boolean;
}

/** What to do. */
export type RemindersParametersOp = "create" | "list" | "cancel" | "snooze";

/** Leave out if it happens once. */
export type RemindersParametersRepeat = "daily" | "weekdays" | "weekly" | "monthly" | "yearly";

/** Sets, lists, cancels and snoozes reminders and timers. */
export interface RemindersParameters {
  /** What to do. */
  op: RemindersParametersOp;
  /** What to remind about. To cancel or snooze: the ref from a result, or the user's words for it, such as 'all timers' or 'the ten-minute timer'. */
  text?: string;
  /** Local date and time it is due, like 2026-12-25T16:00. If it repeats, the first time. To cancel: only if the user names the time; of one that repeats, only that one is left out. To snooze: the new time. */
  when?: string;
  /** Leave out if it happens once. */
  repeat?: RemindersParametersRepeat;
  /** Seconds for a timer or snooze, e.g. 600 for ten minutes. */
  duration?: number;
}

/** What to do. */
export type MemoryParametersOp = "remember" | "recall" | "forget" | "list";

/** Remembers, recalls and forgets facts about the user. */
export interface MemoryParameters {
  /** What to do. */
  op: MemoryParametersOp;
  /** The fact in one short sentence, with any date in full, or what to recall or forget. */
  text?: string;
}

/** 'update' changes only what you give. */
export type RoutinesParametersOp = "create" | "run" | "list" | "update" | "delete";

export interface RoutinesParametersStep {
  /** Tool name, e.g. 'app_open'. */
  action: string;
  /** Its parameters as JSON text, e.g. '{"name": "Outlook"}'. */
  parameters?: string;
}

/** Creates, runs, lists, changes and deletes named sets of actions. */
export interface RoutinesParameters {
  /** 'update' changes only what you give. */
  op: RoutinesParametersOp;
  /** Name of the routine, or the phrase the user said to run it. */
  name?: string;
  /** What the user can say to run it. */
  phrases?: string[];
  /** When it runs by itself: 'daily 09:00', 'weekdays 09:00', 'mon,thu 18:30', or once, like 2026-12-25T16:00. Not for actions that need approval. */
  schedule?: string;
  /** The actions, in order. */
  steps?: RoutinesParametersStep[];
}

/** Reports the state of the PC. */
export interface PcStatusParameters {
}

/** Explains what is slowing the PC. */
export interface PcSlowParameters {
}

/** Use 'screen' if the user does not say. */
export type PhoneSendScreenshotParametersArea = "screen" | "window" | "all_screens";

/** Takes a screenshot and sends it to the user's phone. */
export interface PhoneSendScreenshotParameters {
  /** Use 'screen' if the user does not say. */
  area: PhoneSendScreenshotParametersArea;
}

/** Sends a file to the user's phone. */
export interface PhoneSendFileParameters {
  /** Reference from files_find. */
  ref?: string;
  /** Full path, only if there is no ref. */
  path?: string;
}

/** Begins a longer task, which the planner does. */
export interface StartTaskParameters {
  /** The whole request in the user's own words. */
  goal: string;
  /** How many steps you expect. */
  estimated_steps?: number;
  /** How many documents must be read. */
  documents_to_read?: number;
  /** True if a file or email must be written. */
  needs_writing?: boolean;
  /** True if facts must be found on the web. */
  needs_web_research?: boolean;
}

/** 'pause' keeps it for later: 'take a break with it', 'abhi rok do, baad mein karna'. 'stop' ends it for good, and it can't be carried on: 'cancel the task', 'rehne do, nahi chahiye'. 'progress' says how far it has got. 'answer' hands on an answer or a change. */
export type TaskControlParametersOp = "pause" | "resume" | "stop" | "progress" | "answer";

/** Pauses, resumes or stops a task, reports its progress, or hands on what the user says about it. */
export interface TaskControlParameters {
  /** 'pause' keeps it for later: 'take a break with it', 'abhi rok do, baad mein karna'. 'stop' ends it for good, and it can't be carried on: 'cancel the task', 'rehne do, nahi chahiye'. 'progress' says how far it has got. 'answer' hands on an answer or a change. */
  op: TaskControlParametersOp;
  /** For 'answer': what the user has said, in their own words. For 'stop', if there are several tasks: the title of the one that is meant. */
  text?: string;
}

/** Undoes the most recent file move, rename or delete. */
export interface UndoLastParameters {
}

/** What to do. */
export type BeckonControlParametersOp = "open" | "switch_character" | "quiet_mode" | "game_mode" | "mute_microphone";

/** Page to open. Leave out for the main window. */
export type BeckonControlParametersPage = "talk" | "activity" | "memory" | "routines" | "reminders" | "research" | "settings";

/** Who to switch to. */
export type BeckonControlParametersCharacter = "sterling" | "vesper";

/** For quiet_mode and game_mode. */
export type BeckonControlParametersState = "on" | "off";

/** Controls Beckon itself: its window and pages, character, quiet mode, game mode and microphone. */
export interface BeckonControlParameters {
  /** What to do. */
  op: BeckonControlParametersOp;
  /** Page to open. Leave out for the main window. */
  page?: BeckonControlParametersPage;
  /** Who to switch to. */
  character?: BeckonControlParametersCharacter;
  /** For quiet_mode and game_mode. */
  state?: BeckonControlParametersState;
}

/** Version of the action list, which the app names in its first message. */
export const CATALOGUE_VERSION = 3;

/** The parameters of every action, by its id. */
export interface ActionParameters {
  "app.open": AppOpenParameters;
  "app.close": AppCloseParameters;
  "app.switch": AppSwitchParameters;
  "app.minimise": AppMinimiseParameters;
  "system.volume": SystemVolumeParameters;
  "system.media": SystemMediaParameters;
  "system.brightness": SystemBrightnessParameters;
  "system.bluetooth": SystemBluetoothParameters;
  "system.lock": SystemLockParameters;
  "system.sleep": SystemSleepParameters;
  "system.power": SystemPowerParameters;
  "system.screenshot": SystemScreenshotParameters;
  "files.find": FilesFindParameters;
  "files.open": FilesOpenParameters;
  "files.new_folder": FilesNewFolderParameters;
  "files.move_rename": FilesMoveRenameParameters;
  "files.delete": FilesDeleteParameters;
  "files.read": FilesReadParameters;
  "create.spreadsheet": CreateSpreadsheetParameters;
  "create.document": CreateDocumentParameters;
  "create.note": CreateNoteParameters;
  "create.email_draft": CreateEmailDraftParameters;
  "web.open": WebOpenParameters;
  "web.search_play": WebSearchPlayParameters;
  "web.live_answer": WebLiveAnswerParameters;
  "web.research_report": WebResearchReportParameters;
  "screen.explain": ScreenExplainParameters;
  "clipboard": ClipboardParameters;
  "type_text": TypeTextParameters;
  "reminders": RemindersParameters;
  "memory": MemoryParameters;
  "routines": RoutinesParameters;
  "pc.status": PcStatusParameters;
  "pc.slow": PcSlowParameters;
  "phone.send_screenshot": PhoneSendScreenshotParameters;
  "phone.send_file": PhoneSendFileParameters;
  "start_task": StartTaskParameters;
  "task.control": TaskControlParameters;
  "undo_last": UndoLastParameters;
  "beckon.control": BeckonControlParameters;
}

export type ActionId = keyof ActionParameters;

export const ACTION_IDS = [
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
] as const satisfies readonly ActionId[];
