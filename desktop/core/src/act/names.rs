//! Finds what the user means by a name: "vs code" is Visual Studio Code, "bijli bill" is `बिजली बिल.pdf`, and a letter that was
//! misheard does no harm (spec 10.3, actions 1 and 13). Words count in any order, small mistakes are forgiven, Hindi may stand in
//! either script, and months may be short or long. It is our own because no library knows how Indians spell Hindi in Latin letters.

use std::{iter::Peekable, str::Chars};

/// A name as it is searched: small plain letters, one blank between the words, Hindi in Latin letters, months cut to three
/// letters. The index keeps this beside the real name, so that a search never has to read a name twice.
pub fn fold(name: &str, out: &mut String) {
    out.clear();
    let mut kind = Kind::Between;
    let mut upper_before = false;
    let mut letters = name.chars().peekable();
    while let Some(letter) = letters.next() {
        // "What's" is one word.
        if matches!(letter, '\'' | '’') {
            continue;
        }
        // Notepad++ is not Notepad.
        if letter == '+' {
            shorten_month(out);
            out.push_str(if out.is_empty() { "plus" } else { " plus" });
            kind = Kind::Between;
            continue;
        }
        let now = Kind::of(letter);
        let upper = letter.is_uppercase();
        // "ElectricityBill", "PANCard" and "invoice2026" are two words each.
        let camel =
            upper && kind == Kind::Letter && (!upper_before || letters.peek().is_some_and(|next| next.is_lowercase()));
        if now != Kind::Between && (now != kind || camel) {
            shorten_month(out);
            if !out.is_empty() {
                out.push(' ');
            }
        }
        (kind, upper_before) = (now, upper);
        match letter {
            _ if now == Kind::Between => {}
            '\u{900}'..='\u{97F}' => hindi(letter, &mut letters, out),
            _ if letter.is_ascii() => out.push(letter.to_ascii_lowercase()),
            _ => out.extend(plain(letter)),
        }
    }
    shorten_month(out);
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Between,
    Letter,
    Digit,
}

impl Kind {
    fn of(letter: char) -> Self {
        match letter {
            '0'..='9' | '\u{966}'..='\u{96F}' => Self::Digit,
            // The marks of Hindi vowels are no letters for Rust.
            '\u{900}'..='\u{963}' | '\u{200C}' | '\u{200D}' => Self::Letter,
            _ if letter.is_alphanumeric() => Self::Letter,
            _ => Self::Between,
        }
    }
}

/// "december", "disambar" and "dec" are the same month. Only whole words count, and "may" and "march" stay as they are.
fn shorten_month(out: &mut String) {
    const MONTHS: [(&str, &str); 21] = [
        ("january", "jan"),
        ("janvari", "jan"),
        ("february", "feb"),
        ("farvari", "feb"),
        ("april", "apr"),
        ("june", "jun"),
        ("july", "jul"),
        ("julai", "jul"),
        ("august", "aug"),
        ("agast", "aug"),
        ("september", "sep"),
        ("sept", "sep"),
        ("sitambar", "sep"),
        ("october", "oct"),
        ("aktubar", "oct"),
        ("november", "nov"),
        ("navambar", "nov"),
        ("december", "dec"),
        ("disambar", "dec"),
        ("disanbar", "dec"),
        ("march", "mar"),
    ];
    let start = out.rfind(' ').map_or(0, |blank| blank + 1);
    if let Some((_, short)) = MONTHS.iter().find(|(long, _)| out.get(start..) == Some(*long)) {
        out.truncate(start);
        out.push_str(short);
    }
}

/// The plain letter behind one with an accent. Whatever is not in the table stays as it is, in small letters.
fn plain(letter: char) -> impl Iterator<Item = char> {
    const TABLE: [(&str, char); 12] = [
        ("àáâãäåāăą", 'a'),
        ("çćč", 'c'),
        ("ďđ", 'd'),
        ("èéêëēėęě", 'e'),
        ("ìíîïīį", 'i'),
        ("ñńň", 'n'),
        ("òóôõöøōő", 'o'),
        ("ùúûüūůű", 'u'),
        ("ýÿ", 'y'),
        ("śšș", 's'),
        ("źžż", 'z'),
        ("ğ", 'g'),
    ];
    let mut small = letter.to_lowercase();
    let first = small.next().unwrap_or(letter);
    let found = TABLE.iter().find(|(with, _)| with.contains(first)).map_or(first, |(_, without)| *without);
    std::iter::once(found).chain(small)
}

/// Devanagari as Indians type it in Latin letters. A consonant carries an "a" unless a vowel sign, the sign that takes
/// it away, or the end of the word follows.
fn hindi(letter: char, rest: &mut Peekable<Chars>, out: &mut String) {
    const DOT_BELOW: char = '\u{93C}';
    let dotted = rest.next_if_eq(&DOT_BELOW).is_some();
    let text = match letter {
        'अ' | 'आ' | 'ऑ' | '\u{93E}' => "a",
        'इ' | 'ई' | '\u{93F}' | '\u{940}' => "i",
        'उ' | 'ऊ' | '\u{941}' | '\u{942}' => "u",
        'ऋ' | '\u{943}' => "ri",
        'ए' | '\u{945}' | '\u{947}' => "e",
        'ऐ' | '\u{948}' => "ai",
        'ओ' | '\u{949}' | '\u{94B}' => "o",
        'औ' | '\u{94C}' => "au",
        '\u{901}' | '\u{902}' => "n",
        'क' | '\u{958}' => "k",
        'ख' | '\u{959}' => "kh",
        'ग' | '\u{95A}' => "g",
        'घ' => "gh",
        'ङ' | 'ञ' | 'ण' | 'न' => "n",
        'च' => "ch",
        'छ' => "chh",
        'ज' if dotted => "z",
        'ज' => "j",
        '\u{95B}' => "z",
        'झ' => "jh",
        'ट' | 'त' => "t",
        'ठ' | 'थ' => "th",
        'ड' if dotted => "r",
        'ड' | 'द' => "d",
        '\u{95C}' => "r",
        'ढ' if dotted => "rh",
        'ढ' | 'ध' => "dh",
        '\u{95D}' => "rh",
        'प' => "p",
        'फ' if dotted => "f",
        'फ' => "ph",
        '\u{95E}' => "f",
        'ब' => "b",
        'भ' => "bh",
        'म' => "m",
        'य' | '\u{95F}' => "y",
        'र' => "r",
        'ल' | 'ळ' => "l",
        'व' => "v",
        'श' | 'ष' => "sh",
        'स' => "s",
        'ह' => "h",
        '\u{966}'..='\u{96F}' => {
            out.push(char::from(b'0' + u8::try_from(u32::from(letter) - 0x966).unwrap_or(0)));
            return;
        }
        // The sign that takes the "a" away, and what is not in use any more.
        _ => return,
    };
    out.push_str(text);
    let consonant = matches!(letter, '\u{915}'..='\u{939}' | '\u{958}'..='\u{95F}');
    if consonant && rest.peek().is_some_and(|next| matches!(next, '\u{901}'..='\u{939}' | '\u{958}'..='\u{95F}')) {
        out.push('a');
    }
}

/// One bit for each letter and digit.
fn bit(letter: u8) -> u64 {
    match letter {
        b'a'..=b'z' => 1 << (letter - b'a'),
        b'0'..=b'9' => 1 << (26 + letter - b'0'),
        b' ' => 0,
        _ => 1 << 63,
    }
}

/// Which letters a folded name has, and those that it could be heard with: "google" also has the "u" of "gugal". A search looks
/// at this first, because it takes one step for each name.
pub fn letters(name: &str) -> u64 {
    let (mut all, mut before) = (0, 0);
    for letter in name.bytes() {
        all |= bit(letter);
        all |= match (before, letter) {
            (b'o', b'o') => bit(b'u'),
            (b'e', b'e') | (_, b'y') => bit(b'i'),
            (b'p', b'h') => bit(b'f'),
            (_, b'c' | b'x') => bit(b'k') | bit(b's'),
            (_, b'q') => bit(b'k'),
            (_, b'w') => bit(b'v'),
            (_, b'z') => bit(b'j'),
            _ => 0,
        };
        before = letter;
    }
    all
}

/// The letters of a word that the user has said. An "a" does not count: in Hindi it is often not written.
fn said_letters(word: &str) -> u64 {
    word.bytes().fold(0, |all, letter| all | bit(letter)) & !bit(b'a')
}

/// How a word sounds, roughly: the spellings that Indians use for the same word become one.
fn sound(word: &str, out: &mut Vec<u8>) {
    out.clear();
    let bytes = word.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        let (now, next) = (bytes[at], bytes.get(at + 1).copied());
        let (put, step): (&[u8], usize) = match (now, next) {
            (b'p', Some(b'h')) => (b"f", 2),
            // "chrome" and "Christmas"
            (b'c', Some(b'h')) if bytes.get(at + 2) == Some(&b'r') => (b"k", 2),
            (b'c', Some(b'h')) => (b"c", 2),
            (b'c', Some(b'k')) => (b"k", 2),
            (b's' | b'k' | b'g' | b't' | b'd' | b'b' | b'j', Some(b'h')) => (&bytes[at..=at], 2),
            (b'e', Some(b'e')) => (b"i", 2),
            (b'o', Some(b'o')) => (b"u", 2),
            (b'c', Some(b'e' | b'i' | b'y')) => (b"s", 1),
            (b'c' | b'q', _) => (b"k", 1),
            (b'w', _) => (b"v", 1),
            (b'z', _) => (b"j", 1),
            (b'x', _) => (b"ks", 1),
            (b'y', None) => (b"i", 1),
            _ => (&bytes[at..=at], 1),
        };
        for &letter in put {
            // A letter twice sounds like once.
            if out.last() != Some(&letter) {
                out.push(letter);
            }
        }
        at += step;
    }
    // "yoga" and "yog", "resume" and "resum"
    if out.len() > 3 && matches!(out.last(), Some(b'a' | b'e')) {
        out.pop();
    }
}

/// Whether two sounds have the same four consonants or more. Vowels are written freely: "kailkuletar" is "kalkulator".
fn same_consonants(a: &[u8], b: &[u8]) -> bool {
    let firm = |sound: &[u8]| sound.iter().copied().filter(|letter| !b"aeiou".contains(letter)).collect::<Vec<_>>();
    let mine = firm(a);
    mine.len() >= 4 && a.first() == b.first() && mine == firm(b)
}

/// How many letters have to be changed, added, left out or swapped with the one beside. More than `most` is `None`.
fn mistakes(a: &[u8], b: &[u8], most: usize) -> Option<usize> {
    const LONGEST: usize = 24;
    if a.len().abs_diff(b.len()) > most || a.len() > LONGEST || b.len() > LONGEST {
        return None;
    }
    let mut rows = [[0_u8; LONGEST + 1]; 3];
    for (cell, at) in rows[0].iter_mut().zip(0..) {
        *cell = at;
    }
    for (i, row) in (1..=a.len()).zip(1_u8..) {
        let (now, before, two_before) = (i % 3, (i + 2) % 3, (i + 1) % 3);
        rows[now][0] = row;
        let mut least = row;
        for j in 1..=b.len() {
            let other = u8::from(a[i - 1] != b[j - 1]);
            let mut cost = (rows[before][j - 1] + other).min(rows[before][j] + 1).min(rows[now][j - 1] + 1);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                cost = cost.min(rows[two_before][j - 2] + 1);
            }
            rows[now][j] = cost;
            least = least.min(cost);
        }
        if usize::from(least) > most {
            return None;
        }
    }
    Some(usize::from(rows[a.len() % 3][b.len()])).filter(|found| *found <= most)
}

/// What the user said, prepared once.
#[derive(Clone)]
pub struct Query {
    words: Vec<Word>,
    all: f32,
    /// All of it in one word, because "note pad" is Notepad.
    joined: String,
    /// A word of so many letters or more can be the first letters of a name, such as ITR for "Income Tax Return".
    shortest_initials: usize,
}

#[derive(Clone)]
struct Word {
    text: String,
    sound: Vec<u8>,
    letters: u64,
    /// So many of its letters may be missing in a name.
    spare: u32,
    /// The letters it starts with. A long word may be cut short in a name, such as "inv" for "invoice".
    start: Option<u64>,
    weight: f32,
    number: Option<u64>,
}

/// Words that say nothing about the name, in both languages.
const FILLERS: [&str; 34] = [
    "the",
    "a",
    "an",
    "my",
    "of",
    "for",
    "from",
    "to",
    "in",
    "on",
    "and",
    "file",
    "files",
    "document",
    "folder",
    "app",
    "application",
    "program",
    "software",
    "window",
    "named",
    "called",
    "ka",
    "ki",
    "ke",
    "ko",
    "wala",
    "wali",
    "mera",
    "meri",
    "mere",
    "wo",
    "vo",
    "se",
];

/// Whether a word says nothing about a name.
pub fn is_filler(word: &str) -> bool {
    FILLERS.contains(&word.to_lowercase().as_str())
}

impl Query {
    pub fn of(said: &str) -> Self {
        let mut folded = String::new();
        fold(said, &mut folded);
        let mut parts: Vec<&str> = folded.split(' ').filter(|part| !part.is_empty()).collect();
        if parts.iter().any(|part| !FILLERS.contains(part)) {
            parts.retain(|part| !FILLERS.contains(part));
        }
        let words: Vec<Word> = parts
            .into_iter()
            .map(|text| {
                let mut heard = Vec::new();
                sound(text, &mut heard);
                let number: Option<u64> = text.parse().ok();
                let long = text.len().clamp(2, 9);
                Word {
                    letters: said_letters(text),
                    start: text.get(..3).filter(|_| number.is_none() && text.len() >= 6).map(said_letters),
                    spare: match text.len() {
                        _ if number.is_some() => 0,
                        0..=3 => 0,
                        4..=5 => 1,
                        _ => 2,
                    },
                    // A number of three digits and more says more than any word.
                    weight: if number.is_some() && long > 2 { 9.0 } else { f32::from(u8::try_from(long).unwrap_or(9)) },
                    number,
                    sound: heard,
                    text: text.to_owned(),
                }
            })
            .collect();
        let all = words.iter().map(|word| word.weight).sum();
        let joined = words.iter().map(|word| word.text.as_str()).collect();
        Self { words, all, joined, shortest_initials: 3 }
    }

    /// For the name of an app. Of these there are few, so two letters are enough: "vs" in "vs code".
    pub fn of_an_app(said: &str) -> Self {
        Self { shortest_initials: 2, ..Self::of(said) }
    }

    pub fn is_empty(&self) -> bool {
        self.words.is_empty()
    }

    /// The words that count, for a sentence about them.
    pub fn words(&self) -> impl Iterator<Item = &str> {
        self.words.iter().map(|word| word.text.as_str())
    }

    /// Leaves out the words that are known in another way, such as "pdf", as long as one is left.
    #[must_use]
    pub fn without(mut self, known: impl Fn(&str) -> bool) -> Self {
        if self.words.iter().any(|word| !known(&word.text)) {
            self.words.retain(|word| !known(&word.text));
            self.all = self.words.iter().map(|word| word.weight).sum();
            self.joined = self.words.iter().map(|word| word.text.as_str()).collect();
        }
        self
    }

    /// Whether a name with these letters can fit. This turns down most names before anybody reads them.
    pub fn can(&self, name_letters: u64) -> bool {
        let fitting: f32 = self.words.iter().filter(|word| word.can(name_letters)).map(|word| word.weight).sum();
        fitting >= self.all * LEAST
    }

    /// How well a folded name fits, from 0 to 1. `spare` is memory that is used again and again.
    pub fn score(&self, folded: &str, name_letters: u64, spare: &mut Vec<u8>) -> f32 {
        let mut whole = folded.bytes().filter(|letter| *letter != b' ');
        let starts = self.joined.len() >= 3 && self.joined.bytes().all(|letter| whole.next() == Some(letter));
        if starts && whole.next().is_none() {
            return 1.0;
        }
        let (mut sum, mut hits) = (0.0, 0_u16);
        for word in self.words.iter().filter(|word| word.can(name_letters)) {
            let mut best = word.best(folded, spare);
            if best < 0.6 && (self.shortest_initials..=4).contains(&word.text.len()) && word.is_initials(folded) {
                best = 0.95;
            }
            if best > 0.0 {
                hits += 1;
                sum += best * word.weight;
            }
        }
        if starts && self.words.len() > 1 {
            // "note pad" for "Notepad 2"
            return 0.9;
        }
        if hits == 0 || sum < self.all * LEAST {
            return 0.0;
        }
        // Of two names with all the words, the shorter one is meant.
        let words = u16::try_from(folded.bytes().filter(|letter| *letter == b' ').count() + 1).unwrap_or(u16::MAX);
        (sum / self.all) * 0.95 + (f32::from(hits) / f32::from(words)).min(1.0) * 0.05
    }
}

/// A name in which less than this share of the words was found is no answer.
const LEAST: f32 = 0.4;

impl Word {
    fn can(&self, name_letters: u64) -> bool {
        (self.letters & !name_letters).count_ones() <= self.spare
            || self.start.is_some_and(|start| start & !name_letters == 0)
    }

    /// Whether some words of the name one after the other begin with its letters.
    fn is_initials(&self, folded: &str) -> bool {
        let first: Vec<u8> = folded.split(' ').filter_map(|word| word.bytes().next()).collect();
        self.number.is_none() && first.windows(self.text.len()).any(|some| some == self.text.as_bytes())
    }

    fn best(&self, folded: &str, spare: &mut Vec<u8>) -> f32 {
        let (mut best, mut before): (f32, &str) = (0.0, "");
        for other in folded.split(' ') {
            best = best.max(self.against(other, spare));
            // "marksheet" for "Mark Sheet"
            if best < 0.9
                && !before.is_empty()
                && self.text.strip_prefix(before).is_some_and(|rest| other.starts_with(rest))
            {
                best = 0.9;
            }
            if best >= 1.0 {
                return best;
            }
            before = other;
        }
        best
    }

    fn against(&self, other: &str, spare: &mut Vec<u8>) -> f32 {
        let (mine, long) = (self.text.as_str(), self.text.len());
        if mine == other {
            return 1.0;
        }
        if let Some(number) = self.number {
            // 5 is 05, but 2025 is never 2026.
            return if other.parse() == Ok(number) { 0.95 } else { 0.0 };
        }
        if long >= 3 && other.starts_with(mine) {
            return if other.len() - long <= 2 { 0.95 } else { 0.85 };
        }
        // "invoices" for "invoice", and "inv" in the name for "invoice"
        if other.len() >= 3 && mine.starts_with(other) {
            return if long - other.len() <= 2 { 0.95 } else { 0.55 };
        }
        if long >= 4 && other.ends_with(mine) {
            return 0.8;
        }
        let short = long.min(other.len());
        if short < 3 || long.abs_diff(other.len()) > 3 || (self.letters & !letters(other)).count_ones() > self.spare {
            return 0.0;
        }
        sound(other, spare);
        if *spare == self.sound {
            return 0.9;
        }
        if same_consonants(&self.sound, spare) {
            return 0.8;
        }
        let most = match short {
            0..=3 => return 0.0,
            4..=6 => 1,
            _ => 2,
        };
        // "Slack" is not a misheard "Black": people seldom get the beginning of a word wrong.
        let same_beginning = self.sound.first() == spare.first();
        match mistakes(mine.as_bytes(), other.as_bytes(), most).or_else(|| mistakes(&self.sound, spare, most)) {
            Some(1) if same_beginning => 0.8,
            Some(_) if same_beginning || short > 6 => 0.65,
            _ => 0.0,
        }
    }
}

/// The place of a file among those whose name fits. The name counts most. Of names that fit equally well, the one that was
/// used or changed lately wins, and then the one that is used often. `days` is the age of the later of the two.
pub fn rank(fits: f32, days: f32, times_used: u16) -> f32 {
    let lately = (-days.max(0.0) / 30.0).exp();
    let often = f32::from(times_used).ln_1p() / 5.0;
    fits + lately * 0.10 + often.min(1.0) * 0.05
}

/// What a name can mean among a few things.
#[derive(Debug, PartialEq)]
pub enum Meant<'a, T> {
    Nothing,
    One(&'a T),
    /// Two or more that fit equally well, or one that only sounds alike. The user has to choose. The best comes first.
    Unsure(Vec<&'a T>),
}

/// Below this, a name only sounds alike.
const SURE: f32 = 0.75;
const AT_ALL: f32 = 0.6;
/// The next best one has to be this much worse, or the user has to choose.
const CLEARLY: f32 = 0.04;
/// Nobody chooses from more than this.
const MOST: usize = 5;

/// Which of a few things is meant, such as an app or a window. Each can have several names.
pub fn pick<'a, T>(query: &Query, all: &'a [T], names: impl Fn(&T) -> Vec<&str>) -> Meant<'a, T> {
    let (mut folded, mut spare) = (String::new(), Vec::new());
    let mut found: Vec<(f32, usize, &T)> = Vec::new();
    for one in all {
        let best = names(one).into_iter().map(|name| {
            fold(name, &mut folded);
            (query.score(&folded, letters(&folded), &mut spare), name.chars().count())
        });
        let best = best.max_by(|a, b| a.0.total_cmp(&b.0).then(b.1.cmp(&a.1)));
        if let Some((score, length)) = best.filter(|(score, _)| *score >= AT_ALL) {
            found.push((score, length, one));
        }
    }
    found.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    let Some(&(best, _, first)) = found.first() else { return Meant::Nothing };
    // Whoever says a whole name means that one, and not a longer one that begins with it.
    found.retain(|(score, _, _)| if best >= 1.0 { *score >= 1.0 } else { *score > best - CLEARLY });
    if found.len() == 1 && best >= SURE {
        return Meant::One(first);
    }
    Meant::Unsure(found.into_iter().take(MOST).map(|(_, _, one)| one).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn means(asked: &str, names: &[&'static str]) -> String {
        match pick(&Query::of_an_app(asked), names, |name| vec![name]) {
            Meant::Nothing => String::new(),
            Meant::One(name) => (*name).to_owned(),
            Meant::Unsure(names) => format!("{}?", names.into_iter().copied().collect::<Vec<_>>().join(" or ")),
        }
    }

    #[test]
    fn an_app_is_found_by_the_name_that_people_say() {
        let apps = [
            "Google Chrome",
            "Visual Studio Code",
            "Visual Studio 2022",
            "Word",
            "WordPad",
            "Excel",
            "PowerPoint",
            "WhatsApp",
            "Spotify",
            "Microsoft Edge",
            "File Explorer",
            "Calculator",
            "Notepad",
            "Notepad++",
            "VLC media player",
            "Adobe Photoshop 2026",
            "Black Desert",
        ];
        for (asked, expected) in [
            ("Chrome", "Google Chrome"),
            ("vs code", "Visual Studio Code"),
            ("VS Code", "Visual Studio Code"),
            ("word", "Word"),
            ("power point", "PowerPoint"),
            ("what's app", "WhatsApp"),
            ("whats app", "WhatsApp"),
            ("spotfy", "Spotify"),
            ("edge", "Microsoft Edge"),
            ("explorer", "File Explorer"),
            ("calculater", "Calculator"),
            ("note pad", "Notepad"),
            ("notepad plus plus", "Notepad++"),
            ("vlc", "VLC media player"),
            ("photoshop", "Adobe Photoshop 2026"),
            ("the Excel app", "Excel"),
            ("Tally", ""),
            ("Slack", ""),
            ("notepad", "Notepad"),
            ("wordpad", "WordPad"),
            ("visual studio code", "Visual Studio Code"),
            ("visual studio", "Visual Studio Code or Visual Studio 2022?"),
            ("क्रोम", "Google Chrome"),
            ("गूगल क्रोम", "Google Chrome"),
            ("कैलकुलेटर", "Calculator"),
            ("", ""),
        ] {
            assert_eq!(means(asked, &apps), expected, "{asked}");
        }
    }

    #[test]
    fn the_first_letters_of_a_name_are_enough() {
        assert!(score("ITR", "Income Tax Return 2025.pdf") > 0.8);
        assert!(score("hi", "Hotel Invoice.pdf") < 0.01, "two letters say too little about a file");
    }

    #[test]
    fn strange_names_do_no_harm() {
        let long = "a".repeat(5_000);
        assert!(score(&long, &long) > 0.99);
        assert!(score("--", "budget.xlsx") < 0.01 && score("budget", "...") < 0.01);
        assert_eq!(Query::of("the file").words().collect::<Vec<_>>(), ["the", "file"]);
        assert_eq!(Query::of("budget pdf").without(|word| word == "pdf").words().collect::<Vec<_>>(), ["budget"]);
        assert_eq!(Query::of("pdf").without(|word| word == "pdf").words().collect::<Vec<_>>(), ["pdf"]);
    }

    fn folded(name: &str) -> String {
        let mut out = String::new();
        fold(name, &mut out);
        out
    }

    fn score(said: &str, name: &str) -> f32 {
        let name = folded(name);
        Query::of(said).score(&name, letters(&name), &mut Vec::new())
    }

    #[test]
    fn takes_names_apart() {
        assert_eq!(folded("ElectricityBill_Dec2026 (2).pdf"), "electricity bill dec 2026 2 pdf");
        assert_eq!(folded("PANCard-GSTReturn.JPG"), "pan card gst return jpg");
        assert_eq!(folded("Café résumé.docx"), "cafe resume docx");
        assert_eq!(folded("बिजली बिल दिसंबर २०२६.pdf"), "bijali bil dec 2026 pdf");
        assert_eq!(folded("शादी की फ़ोटो"), "shadi ki foto");
        assert_eq!(folded("___"), "");
    }

    #[test]
    fn forgives_what_ears_get_wrong() {
        for (said, name) in [
            ("aadhar card", "Aadhaar Card Front.jpg"),
            ("reciept", "receipt_0042.pdf"),
            ("bijlee bill", "बिजली बिल.pdf"),
            ("shaadi photos", "shadi_photo.zip"),
            ("december invoice", "Invoice-Dec.pdf"),
            ("invoice 1047", "INV-1047.pdf"),
            ("power point", "PowerPoint Basics.pptx"),
            ("marksheet", "XII Mark Sheet.pdf"),
            ("5 invoice", "invoice_05.pdf"),
            ("कैलकुलेटर", "Calculator notes.txt"),
            ("electrisity bill", "Electricity Bill.pdf"),
        ] {
            assert!(score(said, name) > 0.7, "{said} / {name}: {}", score(said, name));
        }
    }

    #[test]
    fn does_not_take_everything() {
        assert!(score("tax", "Syntax.txt") < 0.01);
        assert!(score("invoice 2025", "invoice 2026.pdf") < score("invoice 2025", "invoice 2025.pdf") - 0.2);
        assert!(score("2025", "2026.pdf") < 0.01);
        assert!(score("", "anything.pdf") < 0.01);
    }

    #[test]
    fn the_newer_one_wins_only_between_equals() {
        assert!(rank(0.95, 1.0, 0) > rank(0.95, 300.0, 0));
        assert!(rank(1.0, 1000.0, 0) > rank(0.8, 0.0, 0));
    }
}
