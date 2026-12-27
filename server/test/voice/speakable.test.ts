import assert from "node:assert/strict";
import { test } from "node:test";
import { speakable } from "../../src/voice/speakable.ts";

const all = (hindi: boolean, examples: Record<string, string>): void => {
  for (const [written, spoken] of Object.entries(examples)) assert.equal(speakable(written, hindi), spoken, written);
};

test("Hindi: money, percent, degrees and units are words, because the voice leaves their signs out", () => all(true, {
  "बिल ₹1,250 का है।": "बिल 1250 रुपये का है.", "बिल Rs. 500 या 300/- का है।": "बिल 500 रुपये या 300 रुपये का है.", "₹99.50 और ₹500.00 बचे।": "99 point 5 रुपये और 500 रुपये बचे.", "₹1 भी नहीं": "1 रुपया भी नहीं",
  "₹1.5 लाख का loan": "डेढ़ लाख रुपये का loan", "500 रु. बचे।": "500 रुपये बचे.", "₹800 रुपये का": "800 रुपये का", "यह $20 का है।": "यह 20 dollars का है.",
  "Volume 30% पर है।": "Volume 30 percent पर है.", "बाहर 24°C है।": "बाहर 24 degree है.", "5 km दूर, 2 kg और 50 km/h पर": "5 kilometre दूर, 2 kilo और 50 kilometre per hour पर", "1 hr में": "1 hour में",
}));

test("Hindi: times are said the way everybody says them", () => all(true, {
  "अभी 3:00 बजे हैं।": "अभी 3 बजे हैं.", "3:30 पर meeting है।": "साढ़े 3 बजे meeting है.", "1:30 बजे या 2:30 बजे": "डेढ़ बजे या ढाई बजे", "10:15 से 10:45 तक": "सवा 10 बजे से पौने 11 बजे तक", "12:45 बजे": "पौने 1 बजे",
  "Train 10:50 पर है।": "Train 10 बजकर 50 मिनट पर है.", "अभी 10:50 बजे हैं।": "अभी 10 बजकर 50 मिनट हैं.", "15:30 को, 21:00 को और 0:15 को": "दोपहर साढ़े 3 बजे को, रात 9 बजे को और रात सवा 12 बजे को", "19:05 पर": "शाम 7 बजकर 5 मिनट पर",
  // Whoever says "PM" says the whole time in English.
  "Meeting 3:30 PM पर है।": "Meeting three thirty PM पर है.", "Call 11 a.m. पर और 4:05pm पर": "Call eleven AM पर और four oh five PM पर",
}));

test("Hindi: long numbers lose nothing, and phone numbers are not billions", () => all(true, {
  "कुल 3,742.5 है।": "कुल 3742 point 5 है.", "Invoice 0418 मिला": "Invoice zero four one eight मिला", "साल में 3,96,000 बचे।": "साल में 396000 बचे.", "0.25 और 12.5": "0 point 2 5 और 12 point 5", "2.5 घंटे और 3.5 साल": "ढाई घंटे और साढ़े 3 साल", "version 2.5 आया।": "version 2 point 5 आया.",
  "98765 43210 पर call कीजिए।": "nine eight seven six five, four three two one zero पर call कीजिये.", "+91 98765-43210 है।": "nine one, nine eight seven six five, four three two one zero है.", "PIN 452001 है।": "pin four five two zero zero one है.", "100000 लोग": "100000 लोग",
  "26/12/2026 को या 2027-01-05 को": "26 दिसंबर 2026 को या 5 जनवरी 2027 को", "45/13/2026 को": "45 by 13 by 2026 को", "5th May को, 1st, 22nd और 30th": "fifth May को, first, twenty second और thirtieth",
  "2-3 दिन, 10–15 minute, 2020-2025": "2 3 दिन, 10 15 minute, 2020 से 2025", "15 × 4 = 8, 12 - 4 और 12 ÷ 4": "15 into 4 = 8, 12 minus 4 और 12 divided by 4", "1920x1080 की screen, 24x7 चालू": "1920 by 1080 की screen, 24 by seven चालू", "3/4 हिस्सा": "3 by 4 हिस्सा",
}));

test("Hindi: 7 and 60 sound the same in these voices, so English says them wherever one could be the other", () => all(true, {
  "इसकी कीमत 7,000 रुपये है।": "इसकी कीमत seven thousand रुपये है.", "7 लाख या 60 लाख": "seven लाख या sixty लाख", "760 लोग, पर 740 भी": "seven hundred and sixty लोग, पर 740 भी", "7 दिन": "seven दिन", "60% और 7.5 GB": "sixty percent और seven point five GB",
  "1960 में, 1907 में, 2007 में": "nineteen sixty में, nineteen oh seven में, two thousand seven में", "1,60,000 का": "one lakh sixty thousand का",
  // Here nobody could take it for the other.
  "सुबह 7 बजे": "सुबह 7 बजे", "7:30 बजे": "साढ़े 7 बजे", "6-7 दिन": "6 7 दिन", "7 से 8 घंटे, 6 से 7 लोग": "7 से 8 घंटे, 6 से 7 लोग", "7 से ज़्यादा": "seven से ज़्यादा", "17, 67 और 70": "17, 67 और 70", "7.5 लाख": "साढ़े 7 लाख",
}));

test("Hindi: names, abbreviations and signs", () => all(true, {
  "IRCTC पर UPI चलता है।": "I R C T C पर U P I चलता है.", "RAM 8 GB है, और PIN भूल गए।": "ram 8 GB है, और pin भूल गए.", "PDF, GST और 2 HR": "PDF, GST और 2 HR", "report_final.pdf और main.py मिली।": "report final dot pdf और main dot py मिली.",
  "Dr. Rao और डॉ. मेहता, चाय vs coffee, etc.": "Doctor Rao और डॉक्टर मेहता, चाय versus coffee, etcetera", "हाँ/नहीं या WiFi/Bluetooth": "हाँ या नहीं या WiFi या Bluetooth", "A/C और #1": "A/C और number 1",
  "हाँ, sir। सब हो गया।": "हाँ, सर. सब हो गया.", "ठीक है, ma'am। बोलिए, boss।": "ठीक है, मैम. बोलिये, बॉस.", "देखिए, इसलिए चाहिए।": "देखिये, इसलिये चाहिये.", "गए, आए और हुए": "गए, आए और हुए",
}));

test("an English sentence in a Hindi reply keeps its numbers in English", () => all(true, {
  "The answer is 391, sir.": "The answer is three hundred and ninety one, sir.", "It costs ₹2,451.20 on the 5th.": "It costs two thousand four hundred and fifty one point two rupees on the fifth.", "RAM is at 78%.": "ram is at seventy eight percent.", "See you at 3:30 PM, or 5:00.": "See you at three thirty PM, or five o'clock.",
}));

test("English: only what its own program does not know", () => all(false, {
  "The bill is ₹1,250, or Rs 1.": "The bill is 1,250 rupees, or 1 rupee.", "You save 3,96,000 a year, not 125,000.": "You save three lakh ninety six thousand a year, not 125,000.", "It is 1,25,50,000 or ₹1,25,000.50.": "It is one crore twenty five lakh fifty thousand or one lakh twenty five thousand point five rupees.",
  "It's 3:00 PM, 10:45 AM, 7:05 or 15:30.": "It's three PM, ten forty five AM, seven oh five or three thirty PM.", "At 9:00.": "At nine o'clock.", "It opens at 0:30.": "It opens at twelve thirty AM.",
  "On 26/12/2026, call 98765 43210.": "On 26 December 2026, call nine eight seven six five, four three two one zero.", "24°C for 10-15 minutes, 5 km at 50 km/h.": "24 degrees for 10 to 15 minutes, 5 kilometres at 50 kilometres per hour.",
  "budget_2.xlsx is open, main.py too.": "budget 2 dot xlsx is open, main dot py too.", "He/she wants tea and/or coffee.": "He or she wants tea and/or coffee.", "5 x 3 is 15, No. 5 is next.": "5 times 3 is 15, number 5 is next.",
  // All of this it reads well by itself.
  "In 1947 it was 30.5 percent, in 2026 it is 2,340 or $20.": "In 1947 it was 30.5 percent, in 2026 it is 2,340 or $20.", "The 5th of May, 2.5 GB of RAM, a PDF. Sir, Dr. Rao is here, e.g. now.": "The 5th of May, 2.5 GB of RAM, a PDF. Sir, Dr. Rao is here, e.g. now.",
}));

test("a text is made ready in a moment, whatever is in it", () => {
  for (const words of ["a", "क", "7", "7 ", "₹1-", "1 x ", "a/", "1:00-", "sir, ", "²", "x "]) for (const hindi of [true, false]) {
    const from = performance.now();
    speakable(words.repeat(4_000 / words.length), hindi);
    assert.ok(performance.now() - from < 150, `${words}: ${Math.round(performance.now() - from)} ms`);
  }
});

test("prices, rates, ranges and minus are said as people say them, in both languages", () => {
  all(false, {
    "Petrol is ₹105/litre, the gym ₹1,500/month.": "Petrol is 105 rupees per litre, the gym 1,500 rupees per month.", "8 glasses/day, 60 km/hr, 8%/year.": "8 glasses per day, 60 kilometres per hour, 8 percent per year.",
    "It costs ₹10-15 lakh, ₹500–1000 or ₹5,000-₹10,000.": "It costs 10 to 15 lakh rupees, 500 to 1000 rupees or 5,000 to 10,000 rupees.", "A salary of 25000-30000, or ₹50K, ₹1L, ₹2Cr or ₹12.5 LPA.": "A salary of 25000 to 30000, or 50 thousand rupees, 1 lakh rupees, 2 crore rupees or 12.5 LPA.",
    "From 3:30-4:30, or 10:00-18:00.": "From three thirty to four thirty, or ten o'clock to six PM.", "At 6.30 pm.": "At six thirty PM.", "It is -5 degrees, or −5°C.": "It is minus 5 degrees, or minus 5 degrees.", "Half of it is ₹0.50.": "Half of it is 50 paise.",
    "Take 1/2 spoon, 1 1/2 cups and 3/4 litre.": "Take half spoon, 1 and a half cups and 3 by 4 litre.", "3x as fast, 2^10.": "3 times as fast, 2 to the power 10.", "2x a day, 3x more.": "2 times a day, 3 times more.",
    // The unknown of an equation is a letter.
    "2x + 3 = 11, so x = 4.": "2x + 3 = 11, so X = 4.", "Plot 5 x 7 cm, and solve for x.": "Plot 5 times 7 centimetres, and solve for X.", "3x - 5 = 10.": "3x minus 5 = 10.", "The derivative of 3x² is 6x.": "The derivative of 3x squared is 6x.", "4 × (3 + 5) = 32.": "4 times (3 + 5) = 32.", "A room of 20 m².": "A room of 20 square metres.",
    "So x - 3 = 8, and x is 11.": "So X minus 3 = 8, and X is 11.", "x² - 4 = 0, 5 - x = 2.": "X squared minus 4 = 0, 5 minus X = 2.", "In the 1990s - long before phones, 25k - 30k a month.": "In the 1990s - long before phones, 25k - 30k a month.",
    "100-45 is 55.": "100 minus 45 is 55.", "10-7 is a score.": "10 to 7 is a score.", "₹2,400 - ₹360 = ₹2,040.": "2,400 rupees minus 360 rupees = 2,040 rupees.", "₹10-15 lakh": "10 to 15 lakh rupees", "The fever is 100.4°F.": "The fever is 100.4 degrees Fahrenheit.", "day/night mode": "day or night mode", "The price/kg is up.": "The price per kg is up.",
    "Come between 7-8 am.": "Come between 7 to eight AM.", "9 AM–5 PM.": "nine AM to five PM.",
  });
  all(true, {
    "कल 7-8 PM पर आइए।": "कल seven से eight PM पर आइये.", "2x + 3 = 11.": "two x + three = eleven.", "2x + 3 = 11, तो x = 4 है।": "2x + 3 = 11, तो x = 4 है.", "7x = 21 है।": "seven x = 21 है.", "यह 3x तेज़ है।": "यह 3 गुना तेज़ है.", "बुखार 100.4°F है।": "बुखार 100 point 4 degree Fahrenheit है.",
    "Petrol ₹105/litre है।": "Petrol 105 रुपये per litre है.", "Rent ₹12,000/महीना है।": "Rent 12000 रुपये महीना है.", "गाड़ी ₹10-15 लाख की है।": "गाड़ी 10 15 लाख रुपये की है.", "₹500-1000 लगेंगे।": "500 से 1000 रुपये लगेंगे.",
    "Meeting 3:30-4:30 है।": "Meeting साढ़े 3 बजे से साढ़े 4 बजे है.", "शाम 6.30 बजे": "शाम साढ़े 6 बजे", "शाम 18:00 बजे": "शाम 6 बजे", "7वीं class, 10वीं class": "7वीं class, 10वीं class", "1/2 चम्मच": "आधा चम्मच", "1 1/2 घंटे": "डेढ़ घंटे",
  });
  // A number that has no name is no reason to fall silent.
  for (const hindi of [true, false]) assert.match(speakable(`1${",00".repeat(200)},000`, hindi), /one zero zero/);
});
