/** Icons in one style: rounded ends, 1.75 px (spec 15.4). Their paths come from Lucide (ISC licence), and Google's G from Google. */
const Icon = ({ paths, size = 20 }: { paths: string[]; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
    {paths.map((d) => <path key={d} d={d} />)}
  </svg>
);

export const MailIcon = () => <Icon paths={["m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7", "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"]} />;
export const WarningIcon = () => <Icon paths={["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3", "M12 9v4", "M12 17h.01"]} />;

export const EyeIcon = () => <Icon paths={["M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0", "M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6"]} />;
export const FileIcon = () => <Icon paths={["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4"]} />;
export const FolderIcon = () => <Icon paths={["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"]} />;

export const MicIcon = () => <Icon paths={["M12 19v3", "M19 10v2a7 7 0 0 1-14 0v-2", "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Z"]} />;
export const MicOffIcon = () => <Icon paths={["M12 19v3", "M15 9.34V5a3 3 0 0 0-5.68-1.33", "M16.95 16.95A7 7 0 0 1 5 12v-2", "M18.89 13.23A7 7 0 0 0 19 12v-2", "m2 2 20 20", "M9 9v3a3 3 0 0 0 5.12 2.12"]} />;

export const UndoIcon = () => <Icon paths={["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"]} />;

export const PencilIcon = () => <Icon paths={["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z", "m15 5 4 4"]} />;
export const BinIcon = () => <Icon paths={["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2", "M10 11v6", "M14 11v6"]} />;
export const PlusIcon = () => <Icon paths={["M5 12h14", "M12 5v14"]} />;
export const CrossIcon = () => <Icon paths={["M18 6 6 18", "m6 6 12 12"]} />;
export const UpIcon = () => <Icon paths={["m18 15-6-6-6 6"]} />;
export const DownIcon = () => <Icon paths={["m6 9 6 6 6-6"]} />;
export const BackIcon = () => <Icon paths={["m12 19-7-7 7-7", "M19 12H5"]} />;
export const ClockIcon = () => <Icon paths={["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20", "M12 6v6l4 2"]} />;
export const BulbIcon = () => <Icon paths={["M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5", "M9 18h6", "M10 22h4"]} />;
export const TickIcon = () => <Icon paths={["M20 6 9 17l-5-5"]} />;
/** These two are drawn by the design (16.4). */
export const PlayIcon = () => <Icon size={18} paths={["M8 5.5v13l10-6.5z"]} />;
export const PauseIcon = () => <Icon size={18} paths={["M9 6v12M15 6v12"]} />;

/** The pages of the main window, as the design draws them. */
const PageIcon = ({ paths, size = 22 }: { paths: string[]; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">{paths.map((d) => <path key={d} d={d} />)}</svg>
);
type Sized = { size?: number };
export const TalkIcon = (props: Sized) => <PageIcon {...props} paths={["M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z", "M5 11a7 7 0 0 0 14 0M12 18v3"]} />;
export const ActivityIcon = (props: Sized) => <PageIcon {...props} paths={["M4 6h16M4 12h16M4 18h10"]} />;
export const MemoryIcon = (props: Sized) => <PageIcon {...props} paths={["M6 4h12v16l-6-4-6 4z"]} />;
export const RoutinesIcon = (props: Sized) => <PageIcon {...props} paths={["M13 3 5 13h6l-1 8 8-10h-6z"]} />;
export const RemindersIcon = (props: Sized) => <PageIcon {...props} paths={["M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0"]} />;
export const ResearchIcon = (props: Sized) => <PageIcon {...props} paths={["M11 5a6 6 0 1 0 0 12 6 6 0 1 0 0-12", "m20 20-4.5-4.5"]} />;
export const SettingsIcon = (props: Sized) => <PageIcon {...props} paths={["M4 7h10M18 7h2M4 17h2M10 17h10", "M16 5a2 2 0 1 0 0 4 2 2 0 1 0 0-4", "M8 15a2 2 0 1 0 0 4 2 2 0 1 0 0-4"]} />;

/** The three buttons of the title bar, as the design draws them. */
const WindowIcon = ({ d }: { d: string }) => (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d={d} /></svg>
);
export const MinimiseIcon = () => <WindowIcon d="M3 8h10" />;
export const MaximiseIcon = () => <WindowIcon d="M4.5 3h7A1.5 1.5 0 0 1 13 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3z" />;
export const CloseIcon = () => <WindowIcon d="M4 4l8 8M12 4l-8 8" />;

export const GoogleIcon = () => (
  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 48 48">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);
