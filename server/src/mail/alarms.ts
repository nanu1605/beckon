/** The same kind of news is sent at most once in this time. */
const AGAIN_AFTER_MS = 6 * 60 * 60_000;

/**
 * News for the owner about the server itself (8.7, 12.12). A voice that goes there and back all day must not fill the mailbox,
 * nor use up the emails of the day: the codes for signing in need them as well.
 */
export const createAlarms = (send: (subject: string, text: string) => void, now: () => number = Date.now) => {
  const last = new Map<string, { at: number; kept: number }>();
  return (kind: string, subject: string, text: string): void => {
    const before = last.get(kind);
    if (before && now() - before.at < AGAIN_AFTER_MS) {
      before.kept += 1;
      return;
    }
    last.set(kind, { at: now(), kept: 0 });
    send(subject, before?.kept ? `${text}\n\nSince the last email about this, it has happened ${before.kept === 1 ? "one more time" : `${before.kept} more times`}.` : text);
  };
};
