/** A sentence on its way to the user. */
export interface Spoken {
  text: string;
  /** Milliseconds of its sound that have been handed on. */
  ms: number;
  /** All of its sound has been handed on. */
  complete: boolean;
}

/** On the low side, so that an estimated length is too long rather than too short. */
export const LETTERS_PER_SECOND = 13;
/** The words end a little before the sound does. */
const TAIL_MS = 150;

/** The words of a sentence that fit into the time the user listened to it. */
export const heardPart = ({ text, ms, complete }: Spoken, listenedMs: number): string => {
  if (complete && listenedMs + TAIL_MS >= ms) return text;
  const length = complete ? ms : Math.max(ms, (text.length / LETTERS_PER_SECOND) * 1000);
  const letters = (text.length * Math.min(listenedMs, ms)) / length;
  let heard = "";
  for (const word of text.split(" ")) {
    const more = heard ? `${heard} ${word}` : word;
    if (more.length > letters) break;
    heard = more;
  }
  return heard && `${heard}—`;
};
