/** Web addresses: who one belongs to, and in which form it goes to the PC. */

/** Letters and digits, and nothing else. */
export const plain = (text: string): string => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");
/** Endings of the web that say nothing about who it is: the "co" in "example.co.in". */
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu", "nic", "in", "res"]);

/** The name that a person would say for an address: "github" for "https://gist.github.com/x". */
export const siteOf = (address: string): string | undefined => {
  try {
    const { hostname, protocol } = new URL(address);
    if (protocol !== "https:" && protocol !== "http:") return undefined;
    const parts = hostname.replace(/^www\./, "").split(".");
    if (parts.length < 2 || /^[\d.:[\]]+$/.test(hostname)) return undefined;
    const name = parts.at(-2)!;
    return parts.length > 2 && SECOND_LEVEL.has(name) ? parts.at(-3)! : name;
  } catch { return undefined; }
};

/** What belongs to one owner: "google.com" for "https://mail.google.com/x", and "irctc.co.in". */
export const domainOf = (address: string): string | undefined => {
  if (siteOf(address) === undefined) return undefined;
  const parts = new URL(address).hostname.split(".");
  return parts.slice(parts.length > 2 && SECOND_LEVEL.has(parts.at(-2)!) ? -3 : -2).join(".");
};

/**
 * A website as the PC will open it, or nothing if this is none. Blanks around it, a missing "https://" in front of "www." or a line break in
 * the middle must not hide it from the checks. So what comes back here is checked, and the same is sent to the PC.
 */
export const asAddress = (text: string): string | undefined => {
  const plain = text.trim();
  try {
    const url = new URL(/^www\./i.test(plain) ? `https://${plain}` : plain);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch { return undefined; }
};

/** The address without what does not matter for whether it is the same page. What stands behind "#" matters: a page can read it. */
export const plainAddress = (address: string): string => {
  try { return new URL(address).href.replace(/#$/, "").replace(/\/$/, ""); } catch { return address; }
};
