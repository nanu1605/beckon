/**
 * What stands in the files of the user must not reach a search company, neither by mistake nor because a file asks for it (17.2). A planner
 * may ask the web what a word in a letter means. But no name of a person, no date of birth, no number and no address of a person out of a
 * file goes along, unless the user has said it themselves or has answered yes. Whoever is stopped wrongly asks in other words, or asks the user.
 */
const clean = (text: string): string => text.normalize("NFC").toLowerCase();
const wordsOf = (text: string): string[] => clean(text).match(/[\p{L}\p{M}]+/gu) ?? [];

// -- Numbers --------------------------------------------------------------------------------------

const isYear = (number: string): boolean => /^(?:19|20)\d\d$/.test(number);
/** Each number by itself, without its commas and dashes: "1,20,000", "44-71920". */
const numbersIn = (text: string): string[] => [...text.matchAll(/\d(?:[\d,./-]*\d)?/gu)].map(([one]) => one.replace(/\D/g, "")).filter((one) => one.length >= 4 && !isYear(one));
/** Several in a row, as phones and accounts are written: "+91 98765 43210". */
const rowsIn = (text: string): string[] => [...text.matchAll(/\d(?:[\d ,./-]*\d)?/gu)].map(([one]) => one.replace(/\D/g, "")).filter((one) => one.length >= 8);
const numbersOut = (asked: string, files: string, said: string): string[] => {
  const [theirs, rows, spoken] = [new Set(numbersIn(files)), rowsIn(files), [...numbersIn(said), ...rowsIn(said)]];
  const inFiles = (one: string): boolean => theirs.has(one) || (one.length >= 6 && rows.some((row) => row.includes(one)));
  const isSaid = (one: string): boolean => spoken.some((other) => other === one || (one.length >= 6 && other.includes(one)));
  return [...numbersIn(asked), ...rowsIn(asked).flatMap((row) => rows.filter((one) => row.includes(one)))].filter((one) => inFiles(one) && !isSaid(one));
};

// -- Dates ----------------------------------------------------------------------------------------

const MONTHS = [
  ["jan", "january", "जनवरी"], ["feb", "february", "फरवरी", "फ़रवरी"], ["mar", "march", "मार्च"], ["apr", "april", "अप्रैल"], ["may", "मई"], ["jun", "june", "जून"], ["jul", "july", "जुलाई"], ["aug", "august", "अगस्त"],
  ["sep", "sept", "september", "सितंबर", "सितम्बर"], ["oct", "october", "अक्टूबर"], ["nov", "november", "नवंबर", "नवम्बर"], ["dec", "december", "दिसंबर", "दिसम्बर"],
].map((names) => names.map(clean));
const monthOf = (word: string): number => MONTHS.findIndex((names) => names.includes(clean(word).replace(/\.$/, ""))) + 1;
/** Whole dates in one form, however they are written. 02/03/1979 is the second of March here. */
const datesIn = (text: string): Set<string> => {
  const found = new Set<string>();
  const add = (day: string, month: number, year: string): void => { if (month >= 1 && month <= 12 && Number(day) >= 1 && Number(day) <= 31) found.add(`${Number(day)}.${month}.${year.length === 2 ? (Number(year) > 40 ? "19" : "20") + year : year}`); };
  for (const [, day, month, year] of text.matchAll(/(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/gu)) add(day!, Number(month), year!);
  for (const [, year, month, day] of text.matchAll(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/gu)) add(day!, Number(month), year!);
  for (const [, day, month, year] of text.matchAll(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?(?: of)?[ -]([\p{L}\p{M}]+)\.?,?[ -](\d{4})(?!\d)/giu)) add(day!, monthOf(month!), year!);
  for (const [, month, day, year] of text.matchAll(/([\p{L}\p{M}]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})(?!\d)/giu)) add(day!, monthOf(month!), year!);
  return found;
};

// -- Names ----------------------------------------------------------------------------------------

/** Words with a capital letter that stand in names of things, places, offices and companies. With one of them, it is nobody's name. */
const THINGS = new Set(wordsOf(`
  a an and as at by for from in into of off on or per the to with new old your our my this that total amount balance date day month year number no name address phone mobile email subject invoice bill receipt order payment due paid price rate cost tax
  income gst pan aadhaar aadhar card account accounts bank banking branch state reserve central national provident fund pension insurance policy premium credit debit loan home car personal savings current fixed deposit interest salary slip pay basic
  gross net allowance deduction company limited ltd pvt private public llp inc corp corporation industries enterprises traders trading services solutions systems technologies technology software group brothers sons stores store shop mart market
  india indian bharat hindustan delhi mumbai navi pune nagpur indore bhopal ujjain jaipur udaipur jodhpur kota ahmedabad surat vadodara rajkot lucknow kanpur agra varanasi noida gurugram gurgaon faridabad ghaziabad patna ranchi kolkata howrah
  bengaluru bangalore mysuru chennai madurai coimbatore hyderabad secunderabad vijayawada visakhapatnam kochi goa chandigarh amritsar ludhiana dehradun shimla srinagar jammu guwahati bhubaneswar raipur pradesh uttar madhya andhra arunachal himachal tamil nadu west
  bengal rajasthan gujarat maharashtra karnataka kerala punjab haryana bihar jharkhand odisha assam telangana uttarakhand chhattisgarh nagar road street lane colony sector block phase floor flat plot house building tower complex park garden station east north south
  united states kingdom us uk uae dubai singapore nepal dollar dollars rupee rupees euro pound
  hospital clinic medical health care blood sugar pressure test report lab laboratory pathology centre center doctor patient department ministry government govt municipal district court high supreme act rule rules section form certificate licence license
  school college university institute board exam examination class course degree
  samsung galaxy apple iphone ipad macbook google pixel microsoft windows office word excel outlook dell hp lenovo asus acer sony lg tata reliance jio airtel vodafone amazon flipkart paytm phonepe maruti suzuki hyundai honda toyota mahindra bajaj hero kia
  hdfc icici sbi axis kotak lic zoho nilkamal godrej asian paints blue dart express train flight airlines railway metro
  january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday
  office chair chairs table desk laptop laptops computer printer paper stationery furniture steel cement quotation quote offer letter contract agreement lease rent notice terms conditions annual quarterly monthly weekly daily summary revenue profit loss growth
  product project website launch manager director officer engineer developer team customer support sales marketing general human resources first second third last final grand sub vitamin`));
/** What stands before a name, in letters and forms. */
const BEFORE = "mr|mrs|ms|miss|dr|prof|shri|sri|smt|kumari|dear|name|patient|employee|customer|tenant|landlord|signed|regards|sincerely|son of|daughter of|wife of|s/o|d/o|w/o|c/o|श्री|श्रीमती|सुश्री|कुमारी|डॉ|नाम|मरीज़|मरीज";
const NAMED = new RegExp(`(?<![\\p{L}\\p{M}])(?:${BEFORE})(?![\\p{L}\\p{M}])[.:,]? *((?:[\\p{L}\\p{M}]+[ ,]*){1,3})`, "giu");
/** "Asha Rao", "RAO, ASHA". */
const CAPITALS = /\p{Lu}[\p{L}\p{M}'’]+(?:,? \p{Lu}[\p{L}\p{M}'’]+)+/gu;
/** The people in a text, each with the words of the name. */
const peopleIn = (text: string): string[][] => {
  const people = [...text.matchAll(CAPITALS)].flatMap(([name]) => {
    // Between two things, a name can stand all the same: "State Bank Asha Rao Indore".
    const parts: string[][] = [[]];
    for (const word of wordsOf(name)) if (THINGS.has(word) || word.length < 2) parts.push([]); else parts.at(-1)!.push(word);
    return parts.filter((part) => part.length >= 2);
  });
  const named = [...text.matchAll(NAMED)].map(([, name]) => wordsOf(name!).filter((word) => !THINGS.has(word))).filter((name) => name.length >= 2);
  return [...people, ...named];
};
/** Two words of the same name, in any order and with others between them. */
const namesOut = (asked: string, files: string, said: string): string[] => {
  const [question, theirs] = [new Set(wordsOf(asked)), new Set(wordsOf(said))];
  return peopleIn(files).flatMap((name) => { const both = name.filter((word) => question.has(word)); return new Set(both).size >= 2 && !both.every((word) => theirs.has(word)) ? [both.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ")] : []; });
};

/** What of this stands in the files, and not in what the user has said. */
export const privateIn = (asked: string, files: string, said: string): string[] => {
  if (!files.trim() || !asked.trim()) return [];
  const emails = (text: string): Set<string> => new Set((clean(text).match(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu) ?? []));
  const out = <T>(all: Set<T>, known: Set<T>, spoken: Set<T>): T[] => [...all].filter((one) => known.has(one) && !spoken.has(one));
  return [...new Set([
    ...numbersOut(asked, files, said), ...out(datesIn(asked), datesIn(files), datesIn(said)), ...out(emails(asked), emails(files), emails(said)), ...namesOut(asked, files, said),
  ])];
};

/** "Yes, you can look her up", "हाँ, देख लीजिए": begins with a yes, and nothing in it speaks against it. */
const BEGINS_YES = /^(?:yes|yeah|yep|sure|ok|okay|of course|go ahead|please do|do it|haa?n|ji|theek|thik|bilkul|हाँ|हां|जी|ठीक|बिल्कुल|ओके)(?![\p{L}\p{M}])/iu;
const SPEAKS_AGAINST = /(?<![\p{L}\p{M}])(?:no|not|don'?t|do not|never|without|but|only|mat|nahi|nahin|na|मत|नहीं|नही|बिना|लेकिन|सिर्फ़?)(?![\p{L}\p{M}])/iu;
export const agrees = (words: string): boolean => { const text = words.normalize("NFC").replaceAll("’", "'").trim(); return BEGINS_YES.test(text) && !SPEAKS_AGAINST.test(text); };
