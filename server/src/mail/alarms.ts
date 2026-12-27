/** The same news is sent at most once in this time. */
const AGAIN_AFTER_MS = 6 * 60 * 60_000;

interface News {
  /** The same for news that say the same. */
  kind: string;
  subject: string;
  text: string;
}

/**
 * News for the owner about the server itself (8.7, 12.12). A voice that goes there and back all day must not fill the mailbox,
 * nor use up the emails of the day: the codes for signing in need them as well. `about` is what the news is about. If the latest
 * one about something was held back, it is sent later, or the last email would say the opposite of what is true.
 */
export const createAlarms = (
  send: (subject: string, text: string) => void, now: () => number = Date.now, wait: (work: () => void, ms: number) => void = (work, ms) => void setTimeout(work, ms).unref(),
) => {
  const sent = new Map<string, { at: number; heldBack: number }>();
  const waiting = new Map<string, News>();
  const tell = (about: string, news: News, again: boolean): void => {
    const before = sent.get(news.kind);
    const left = before ? before.at + AGAIN_AFTER_MS - now() : 0;
    if (before && left > 0) {
      if (!again) before.heldBack += 1;
      if (again || !waiting.has(about)) wait(() => {
        const latest = waiting.get(about);
        if (latest) tell(about, latest, true);
      }, left);
      waiting.set(about, news);
      return;
    }
    waiting.delete(about);
    sent.set(news.kind, { at: now(), heldBack: 0 });
    const more = before?.heldBack ? `\n\nSince the last email about this, it has happened ${before.heldBack === 1 ? "one more time" : `${before.heldBack} more times`}.` : "";
    send(news.subject, news.text + more);
  };
  return (about: string, kind: string, subject: string, text: string): void => tell(about, { kind: `${about}: ${kind}`, subject, text }, false);
};
