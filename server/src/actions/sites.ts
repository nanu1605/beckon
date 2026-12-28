import { domainOf } from "./outside.ts";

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
  hotstar: "https://www.hotstar.com/", jiohotstar: "https://www.hotstar.com/", "prime video": "https://www.primevideo.com/", "the hindu": "https://www.thehindu.com/", ndtv: "https://www.ndtv.com/", "times of india": "https://timesofindia.indiatimes.com/",
};
/** Those whose address is their name with ".com". */
for (const name of "google youtube facebook instagram linkedin github gitlab netflix spotify reddit quora medium pinterest flipkart myntra meesho ajio nykaa zomato swiggy makemytrip goibibo paytm phonepe canva figma microsoft office apple bing yahoo booking airbnb coursera udemy leetcode cricbuzz espncricinfo moneycontrol naukri indeed olx quikr justdial bookmyshow truecaller zoom slack trello dropbox adobe imdb duolingo".split(" ")) SITES[name] ??= `https://www.${name}.com/`;

const OURS = new Set(Object.values(SITES).map(domainOf));
/** Whether an address belongs to one of these websites, whichever page of it. */
export const isKnownSite = (address: string): boolean => { const domain = domainOf(address); return domain !== undefined && OURS.has(domain); };

/** The address of a website by its name, or as it stands there: "example.in" is one already. */
export const addressOf = (site: string): string | undefined => {
  const name = site.trim().toLowerCase().replace(/^the /, "").replace(/^(?:website|site) (?:of )?|\s+(?:website|site|web)$/g, "").replace(/\s+/g, " ");
  if (Object.hasOwn(SITES, name)) return SITES[name];
  if (/^https?:\/\//.test(name)) return site.trim();
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/\S*)?$/.test(name) ? `https://${name}` : undefined;
};
