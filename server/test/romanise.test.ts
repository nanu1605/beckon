import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { romanise } from "../src/lib/romanise.ts";

/** Checks "word spelling" pairs. Each word stands inside a sentence, where no capital letter is due. */
const written = (pairs: string): void => {
  for (const pair of pairs.trim().split(/\s*,\s*/)) {
    const [word, spelling] = pair.split(/ (.+)/) as [string, string];
    assert.equal(romanise(`x ${word}`), `x ${spelling}`, word);
  }
};
const same = (texts: Record<string, string>): void => { for (const [hindi, roman] of Object.entries(texts)) assert.equal(romanise(hindi), roman); };

test("captions show Hindi the way it is typed in chats (7.3)", () => {
  same({
    "ठीक है, sir": "Theek hai, sir",
    "मैं समझ गई।": "Main samajh gayi.",
    "क्या हाल है?": "Kya haal hai?",
    "अभी देखते हैं।": "Abhi dekhte hain.",
    "Chrome खोल दिया।": "Chrome khol diya.",
    "पता नहीं वह फ़ाइल कहाँ गई, पर ढूँढ लूँगा।": "Pata nahin woh file kahan gayi, par dhoond lunga.",
    "आप कहें तो रात आठ बजे याद करा दूँ?": "Aap kahein toh raat aath baje yaad kara doon?",
  });
});

test("frequent words are written as they stand in the list", () => {
  written("नहीं nahin, में mein, हूँ hoon, यह yeh, क्यों kyun, अच्छा achha, बच्चा bachcha, ज़्यादा zyada, ज़रूर zaroor, काम kaam, राम Raam, पानी paani, सड़कें sadkein, छह chhe, हिंदी Hindi");
  written("जरा zara, लडका ladka, पांच paanch, हिन्दी Hindi, गये gaye, गयी gayi, चाहिये chahiye, सफर safar, महत्त्व mahatva, काेशिश koshish, काैन kaun, अाज aaj, अच्\u200dछा achha"); // in other ways of writing them
});

test("an a that is not spoken is not written", () => {
  written("कमल kamal, चमक chamak, चमकीला chamkeela, मछली machli, बिजलीघर bijlighar, मतलबी matlabi, हरकतें harkatein, चटपटा chatpata, कसरत kasrat, जगमग jagmag");
  written("झगड़ना jhagadna, पिघलना pighalna, भरते bharte, उलझकर ulajhkar, पकड़वाना pakadwana, निकलते nikalte, सुंदरता sundarta");
  written("पागलपन pagalpan, जीवनशैली jeevanshaili, उपकरण upkaran, नगरपालिका nagarpalika, बेख़बर bekhabar, मददगार madadgaar");
  written("मित्र mitra, सत्य satya, कार्य karya, प्रश्न prashna, विश्व vishwa, यज्ञ yagya, प्रिय priya, वृद्ध vriddh, धर्म dharm, भिन्न bhinn");
  written("प्रगति pragati, अनुमति anumati, नियमित niyamit, विषयों vishayon, प्रचलित prachalit, राज्यसभा rajyasabha, वातावरण vatavaran, ज़िंदगी zindagi, जंगली jangli, परंपरा parampara");
});

test("the consonants", () => {
  written("पत्थर patthar, मक्खन makkhan, चिट्ठी chitthi, मिट्टी mitti, इच्छा ichha, मच्छर machhar, सच्चाई sachchai, डिब्बा dibba");
  written("छाता chhaata, पंछी panchhi, कछुआ kachua, आज्ञा aagya, पक्षी pakshi, परिश्रम parishram, कृपा kripa, ऋषि rishi, गृह grih");
  written("ज़मानत zamanat, ज़िद zid, चढ़ना chadhna, घोड़ा ghoda, क़लम kalam, बाग़ baag, बर्फ़ barf, बर्फ barf");
  written("फूल phool, फ़ूल phool, फेंकना phenkna, फ़ुर्सत fursat, फसल fasal, अफ़वाह afwaah"); // the dot is often forgotten or misplaced
  written("तवा tawa, सेवा seva, स्वाद swaad, महत्वपूर्ण mahatvapurn, दरवाज़े darwaze, सजावट sajawat, ताक़तवर takatwar, घरवाली gharwali, गाड़ीवाला gadiwala, पूर्व purv");
});

test("the vowels", () => {
  written("शान shaan, नाली naali, किनारा kinara, मकान makaan, आदान aadan, तालाब talaab, वास्ता vasta, मार्ग marg, साधु sadhu, काका kaka, डालूँगा daalunga, झरना jharna, डेरा dera");
  written("तीर teer, टोली toli, स्त्री stri, परीक्षा pariksha, पीजिए pijiye, सीढ़ी seedhi, बीबी bibi, गोपनीय gopniya, पलकें palkein");
  written("फूलदान phooldaan, भालू bhaalu, मूल्य mulya, जूँ joon, हँसूँगा hansunga, लिखूँ likhun, न्यूनतम nyuntam, मैदान maidaan, चौराहा chauraha");
  written("छुए chhue, सोए soye, साया saya, नहाएगा nahayega, नहाइए nahaiye, कमाई kamai, लिखवाई likhwayi, रसोई rasoi, जिओ jiyo, मिठाइयाँ mithaiyan, हिंदुओं hinduon");
  written("सहना sehna, बह beh, सहा saha, बहरा behra, सतह satah, महफ़िल mehfil, अहसास ehsaas, ग्रह grah, निःशुल्क nishulk, अतः atah");
});

test("ँ and ं, before each kind of letter and at the end", () => {
  written("सिंदूर sindoor, सिन्दूर sindoor, कंबल kambal, कम्बल kambal, चंदन chandan, साँप saanp, काँच kaanch, कांच kaanch, संविधान samvidhaan, गंवार ganwaar");
  written("कुआँ kuan, चिड़ियाँ chidiyan, पहाड़ों pahadon, किरणें kirnein, करतीं karti, स्वयं swayam");
});

test("a verb is written the same way in all its forms", () => {
  written("रहा raha, रही rahi, रहे rahe, गया gaya, गई gayi, गए gaye, होगा hoga, होगी hogi, होंगे honge, करूँगा karunga, करूँगी karungi, कीजिए kijiye");
  written("डालना daalna, डालो daalo, डालेगा daalega, डालिए daaliye, सुधारना sudhaarna, सुधारो sudhaaro, सुधारें sudhaarein, निकालें nikaalein, निकलें niklein");
  written("बोलें bolein, सुनें sunein, रोकें rokein"); // "ball", "sun" and "rock" are English words, too
});

test("English words get their English spelling", () => {
  written("वॉल्यूम volume, क्रोम Chrome, फोल्डर folder, रिमाइंडर reminder, स्क्रीनशॉट screenshot, कंप्यूटर computer, लैपटॉप laptop, मीटिंग meeting, म्यूजिक music, यूट्यूब YouTube");
  written("फ़ॉर्मेट format, फॉर्मैट format, फोर्मेट format, कम्प्यूटर computer, कम्प्लीट complete, सॉफ्टवेअर software, प्रेजेंटेशन presentation"); // one word in several ways
  written("कॉंफ्रेंस conference, वीकल vehicle, वाइरल viral, प्लेअर player, अडवांस advance, मैस्सेज message");
  written("फाइलें files, फाइलों files, फ़ाइल्स files, ऐप्स apps, बैटरियाँ batteries, कंपनियों companies, ऑप्शन्स options, प्लानिंग planning, शेयरिंग sharing, अपडेटेड updated, परफेक्टली perfectly");
  written("पीडीएफ PDF, यूएसबी USB, एचडीएमआई HDMI, पीसी PC, पावरबैंक powerbank, एक्सटेंडर extender");
  written("सटीक sateek, गोली goli, फँस phans, सीटियाँ seetiyan"); // these only sound a little like "stick", "go", "fun" and "city"
  same({
    "वाई-फ़ाई और वाई फाई": "Wi-Fi aur Wi-Fi", "एन डी टी वी": "NDTV", "राहुल जी आई टी में हैं": "Rahul ji IT mein hain", "बी2 और ए२": "B2 aur A2",
    "थोड़ी सी जगह C drive पर, या सी ड्राइव पर": "Thodi si jagah C drive par, ya C drive par", "यह नंबर फोन पे लिख लो": "Yeh number phone pe likh lo",
    "पतंग कट गई, यह लाइन कट कर दो": "Patang kat gayi, yeh line cut kar do", "थक गए तो लेट जाओ, बस लेट है": "Thak gaye toh let jao, bas late hai",
  });
});

test("a sentence begins with a capital letter if Hindi stands there", () => {
  same({
    "मिल गया, sir. अब? चलो! ठीक।\nऔर कुछ": "Mil gaya, sir. Ab? Chalo! Theek.\nAur kuch",
    "chrome खुल गया। iPhone और आईफोन": "chrome khul gaya. iPhone aur iPhone",
    "आईफोन मिला": "iPhone mila",
    "\"हाँ,\" उसने कहा, (ठीक है)": "\"Haan,\" usne kaha, (theek hai)",
    "😀 क्या बात है": "😀 Kya baat hai",
    "5 मिनट... एक पल… बस": "5 minute... ek pal… bas",
    "मीटिंग 6 p.m. को, etc. और डॉ. शर्मा": "Meeting 6 p.m. ko, etc. aur Dr. Sharma",
    "1. दूध\n2. चाय": "1. Doodh\n2. Chai",
  });
});

test("everything but Hindi stays as it is, byte for byte", () => {
  for (const text of ["", " ", "Chrome is open, sir.", "Theek hai, sir! \t naïve café ½ — “ok” 👩‍💻\r\n", "ગુજરાતી ਪੰਜਾਬੀ اردو 中文", "e\u0301 \u200d\u200c \ufeff"]) assert.equal(romanise(text), text);
  same({ "naïve e\u0301 👨‍👩‍👧 ₹1,500.50 कल C:\\Users\\a.txt": "naïve e\u0301 👨‍👩‍👧 ₹1,500.50 kal C:\\Users\\a.txt", "१०:३० बजे, ६४%": "10:30 baje, 64%", "५वाँ, 10वें॥": "5va, 10ve." });
});

test("no text can stop it, and no Devanagari is left", () => {
  const signs = [...Array.from({ length: 128 }, (_, at) => String.fromCharCode(0x900 + at)), " ", ".", "-", "7", "a", "\u200d"];
  let seed = 1;
  for (let round = 0; round < 5000; round += 1) {
    let text = "";
    for (let at = 0; at < 12; at += 1) text += signs[(seed = (seed * 48271) % 2147483647) % signs.length];
    assert.doesNotMatch(romanise(text), /[\u0900-\u097f]|undefined/, JSON.stringify(text));
  }
});

test("a long caption takes a few milliseconds, and a sound that never ends does not block the server", () => {
  const known = "अख़बार कहता है, कल सुबह तक तेज़ बारिश होगी, इसलिए छाता मत भूलना। Chrome बंद है, और पार्टी के गाने तैयार हैं। ";
  const unknown = "कछुआ धीरे-धीरे चलता रहा, खरगोश पेड़ के नीचे सुस्ताने लगा। गिलहरी ने अखरोट छिपाया। ";
  const text = (known + unknown).repeat(20).slice(0, 2000);
  const times = Array.from({ length: 30 }, () => { const from = performance.now(); romanise(text); return performance.now() - from; });
  assert.ok(Math.min(...times) < 5, `${Math.min(...times)} ms`);
  const from = performance.now();
  assert.match(romanise("ए".repeat(100_000)), /^A+$/);
  assert.ok(performance.now() - from < 3000);
});

test("the list can be read, and names no word twice", () => {
  const lines = readFileSync(new URL("../data/hindi-words.txt", import.meta.url), "utf8").split("\n");
  const seen = new Set<string>();
  const count: Record<string, number> = {};
  let part = "";
  for (const line of lines) {
    if (line.startsWith("[")) part = line;
    if (!line || /^[[#]/.test(line)) continue;
    for (const entry of line.split(", ")) {
      const [, ways] = /^[A-Za-z][A-Za-z' -]* ([\u0900-\u097f][\u0900-\u097f -]*)$/.exec(entry) ?? assert.fail(`cannot read "${entry}"`);
      count[part] = (count[part] ?? 0) + 1;
      for (const way of ways!.split(" ")) assert.ok(!seen.has(way) && seen.add(way), `${way} stands there twice`);
    }
  }
  assert.ok(count["[Hindi words]"]! > 800 && count["[English words]"]! > 250 && count["[Names]"]! > 100, JSON.stringify(count));
});
