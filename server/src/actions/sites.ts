import { domainOf, plainAddress } from "./address.ts";

/**
 * Websites that people call by their name. Nobody guesses an address: "name.com" can belong to somebody who lives from such guesses. So
 * banks are not in here either, because their addresses are changing. What is missing here is searched for.
 */
const SITES: Record<string, string> = {
  gmail: "https://mail.google.com/", "google mail": "https://mail.google.com/", "google drive": "https://drive.google.com/", "google docs": "https://docs.google.com/", "google sheets": "https://docs.google.com/spreadsheets/", "google calendar": "https://calendar.google.com/",
  "google maps": "https://www.google.com/maps", maps: "https://www.google.com/maps", "google photos": "https://photos.google.com/", "google translate": "https://translate.google.com/", "google meet": "https://meet.google.com/", gemini: "https://gemini.google.com/",
  "youtube music": "https://music.youtube.com/", "yt music": "https://music.youtube.com/", whatsapp: "https://web.whatsapp.com/", "whatsapp web": "https://web.whatsapp.com/", telegram: "https://web.telegram.org/", outlook: "https://outlook.live.com/mail/",
  twitter: "https://x.com/", x: "https://x.com/", chatgpt: "https://chatgpt.com/", claude: "https://claude.ai/", wikipedia: "https://www.wikipedia.org/", "stack overflow": "https://stackoverflow.com/", notion: "https://www.notion.so/", geeksforgeeks: "https://www.geeksforgeeks.org/",
  amazon: "https://www.amazon.in/", irctc: "https://www.irctc.co.in/", digilocker: "https://www.digilocker.gov.in/", aadhaar: "https://uidai.gov.in/", uidai: "https://uidai.gov.in/", gst: "https://www.gst.gov.in/", "income tax": "https://www.incometax.gov.in/", epfo: "https://www.epfindia.gov.in/",
  hotstar: "https://www.hotstar.com/", jiohotstar: "https://www.hotstar.com/", "prime video": "https://www.primevideo.com/", hindu: "https://www.thehindu.com/", ndtv: "https://www.ndtv.com/", "times of india": "https://timesofindia.indiatimes.com/",
};
/** Those whose address is their name with ".com". */
for (const name of "google youtube facebook instagram linkedin github gitlab netflix spotify reddit quora medium pinterest flipkart myntra meesho ajio nykaa zomato swiggy makemytrip goibibo paytm phonepe canva figma microsoft office apple bing yahoo booking airbnb coursera udemy leetcode cricbuzz espncricinfo moneycontrol naukri indeed olx quikr justdial bookmyshow truecaller zoom slack trello dropbox adobe imdb duolingo".split(" ")) SITES[name] ??= `https://www.${name}.com/`;

const OURS = new Set(Object.values(SITES).map(domainOf));
/** Whether an address belongs to one of these websites, whichever page of it. On many of them, anybody can put up a page or a file. */
export const isKnownSite = (address: string): boolean => { const domain = domainOf(address); return domain !== undefined && OURS.has(domain); };

/** The names under which exactly this page stands in the list: "gmail" for the front page of mail.google.com. */
const NAMES = new Map<string, string[]>();
for (const [name, address] of Object.entries(SITES)) NAMES.set(plainAddress(address), [...(NAMES.get(plainAddress(address)) ?? []), name]);
export const namesOf = (address: string): string[] => NAMES.get(plainAddress(address)) ?? [];

const HOSTS = new Set(Object.values(SITES).map((address) => new URL(address).hostname.replace(/^www\./, "")));
/**
 * Pages of these belong to the company itself, or hold nothing but films, goods and maps. Everywhere else, a page behind the front page can be
 * a stranger's: a program at GitHub, a form at Google, a message that WhatsApp has written already.
 */
const ONLY_THEIRS = new Set(["youtube.com", "music.youtube.com", "mail.google.com", "calendar.google.com", "photos.google.com", "translate.google.com", "amazon.in", "flipkart.com", "myntra.com", "irctc.co.in", "netflix.com", "hotstar.com", "primevideo.com", "spotify.com", "swiggy.com", "zomato.com", "bookmyshow.com", "makemytrip.com", "goibibo.com",
  "wikipedia.org", "en.wikipedia.org", "hi.wikipedia.org", "cricbuzz.com", "espncricinfo.com", "moneycontrol.com", "ndtv.com", "thehindu.com", "timesofindia.indiatimes.com", "imdb.com", "digilocker.gov.in", "uidai.gov.in", "gst.gov.in", "incometax.gov.in", "epfindia.gov.in"]);

/** Whether everybody knows whose page this is: one from the list, a front page of theirs, or one where no stranger can put up anything. */
export const isTheirOwn = (address: string): boolean => {
  if (domainOf(address) === undefined) return false;
  if (namesOf(address).length > 0) return true;
  const { hostname, pathname, search, hash, port, username } = new URL(address);
  if (port || username) return false;
  const host = hostname.replace(/^www\./, "");
  if (HOSTS.has(host) && pathname.length <= 1 && !search && !hash) return true;
  return ONLY_THEIRS.has(host) || (host === "google.com" && /^\/(?:maps|search)(?:[/?]|$)/.test(pathname + search));
};

/** The address of a website by its name, or as it stands there: "example.in" is one already. */
export const addressOf = (site: string): string | undefined => {
  const name = site.trim().toLowerCase().replace(/^the /, "").replace(/^(?:website|site) (?:of )?|\s+(?:website|site|web)$/g, "").replace(/\s+/g, " ");
  if (Object.hasOwn(SITES, name)) return SITES[name];
  if (/^https?:\/\//.test(name)) return site.trim();
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/\S*)?$/.test(name) ? `https://${name}` : undefined;
};
