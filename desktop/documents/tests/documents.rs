//! Whole files: what is written can be read again, also in Hindi, and a file that was made to break readers breaks nothing.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant},
};

use beckon_documents::write::{Document, docx, pdf, xlsx};

const HERE: &str = env!("CARGO_MANIFEST_DIR");

/// Reads a file as the app does, in a process of its own. Returns the text, or what was wrong with it.
fn read(file: &Path) -> (bool, String) {
    let reader = env!("CARGO_BIN_EXE_read-document");
    // On Windows, the second process limits its own memory. Elsewhere, the shell does it.
    let output = if cfg!(windows) {
        Command::new(reader).arg(file).output()
    } else {
        Command::new("sh").args(["-c", "ulimit -v 900000 && exec \"$0\" \"$1\"", reader]).arg(file).output()
    };
    let output = output.expect("the reader starts");
    (output.status.success(), String::from_utf8(output.stdout).expect("it writes text"))
}

fn folder(name: &str) -> PathBuf {
    let folder = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    fs::create_dir_all(&folder).unwrap();
    folder
}

fn sample(name: &str) -> String {
    fs::read_to_string(format!("{HERE}/tests/samples/{name}")).unwrap()
}

#[test]
fn what_is_written_can_be_read_again_in_english_and_hindi() {
    let folder = folder("again");
    let document: Document = serde_json::from_str(&sample("document.json")).unwrap();
    let book: xlsx::Book = serde_json::from_str(&sample("book.json")).unwrap();
    for (name, bytes) in [
        ("review.docx", docx::write(&document).unwrap()),
        ("review.pdf", pdf::write(&document).unwrap()),
        ("sales.xlsx", xlsx::write(&book).unwrap()),
    ] {
        let file = folder.join(name);
        fs::write(&file, bytes).unwrap();
        let (fine, text) = read(&file);
        assert!(fine, "{name}: {text}");
        let words: &[&str] = if name.ends_with("xlsx") {
            // The third amount is worked out by a formula, and the reader sees its value.
            &["बिक्री", "रमेश शर्मा", "Cement", "=1+1 is only text", "+91 98765 43210", "46200", "Expenses"]
        } else {
            &[
                "Quarterly review",
                "मुख्य बातें",
                "विद्यार्थियों",
                "राष्ट्र",
                "12.5%",
                "INV-2026-118",
                "| ₹46,200.00",
                "Compare prices",
            ]
        };
        for word in words {
            assert!(text.contains(word), "{name} lacks {word}:\n{text}");
        }
        assert!(!text.contains("**"), "{name}");
    }
}

/// Files that unpack to gigabytes, go round in circles or draw for ever. Each gets an answer in time, and this program goes on.
#[test]
fn a_hostile_file_takes_nothing_with_it() {
    let files = fs::read_dir(format!("{HERE}/tests/hostile")).unwrap().map(|entry| entry.unwrap().path());
    let all: Vec<_> = files
        .map(|file| {
            // Two at a time, because each may take half a gigabyte.
            thread::spawn(move || {
                let began = Instant::now();
                let (fine, text) = read(&file);
                (file, fine, text, began.elapsed())
            })
        })
        .collect::<Vec<_>>();
    assert!(all.len() > 8);
    for one in all {
        let (file, fine, text, took) = one.join().unwrap();
        let name = file.file_name().unwrap().to_string_lossy().into_owned();
        println!("{name}: {fine} {} in {took:?}", text.chars().take(40).collect::<String>().trim());
        assert!(took < Duration::from_secs(25), "{name} took {took:?}");
        assert!(fine || text.contains("Problem(") || text.contains("Broken"), "{name}: {text}");
    }
}

/// The same row of numbers each time.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, most: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        usize::try_from(self.0 >> 33).unwrap() % most
    }

    fn text(&mut self) -> String {
        const PIECES: [&str; 24] = [
            "",
            " ",
            "word",
            "शब्द",
            "क्षत्रिय",
            "₹1,25,000",
            "\u{1}",
            "\t",
            "\n",
            "ि",
            "्",
            "😀",
            "→",
            "**",
            "[a](https://b.example/c)",
            "](http",
            "=SUM(A1:A9)",
            "-400",
            "0.1",
            "2026-12-25",
            "<b>&\"'",
            "averyveryveryveryveryveryveryveryveryveryveryverylongword",
            "\u{200d}",
            "09876543210",
        ];
        (0..self.roll(9)).map(|_| PIECES[self.roll(PIECES.len())]).collect::<Vec<_>>().join(if self.roll(3) == 0 {
            ""
        } else {
            " "
        })
    }

    fn texts(&mut self, most: usize) -> Vec<String> {
        (0..self.roll(most + 1)).map(|_| self.text()).collect()
    }

    fn rows(&mut self, most: usize) -> Vec<Vec<String>> {
        (0..self.roll(most + 1)).map(|_| self.texts(6)).collect()
    }
}

/// A model can write anything into the parameters. Whatever it is, there is a file that opens, or a sentence about what is wrong.
#[test]
fn odd_wishes_make_a_file_or_a_sentence() {
    let mut dice = Dice(7);
    let folder = folder("odd");
    for number in 0..60 {
        let blocks: Vec<serde_json::Value> = (0..dice.roll(9))
            .map(|_| match dice.roll(7) {
                0 => serde_json::json!({ "kind": "heading", "text": dice.text() }),
                1 => serde_json::json!({ "kind": "paragraph", "text": dice.text() }),
                2 => serde_json::json!({ "kind": "bullet_list", "items": dice.texts(5) }),
                3 => serde_json::json!({ "kind": "numbered_list", "items": dice.texts(5) }),
                4 => serde_json::json!({ "kind": "table", "rows": dice.rows(60) }),
                5 => serde_json::json!({ "kind": "sources", "items": dice.texts(4) }),
                _ => serde_json::json!({ "kind": "page_break" }),
            })
            .collect();
        let document: Document =
            serde_json::from_value(serde_json::json!({ "title": dice.text(), "blocks": blocks })).unwrap();
        let sheets: Vec<serde_json::Value> = (0..=dice.roll(3))
            .map(|_| {
                let columns = dice.texts(6);
                serde_json::json!({ "name": dice.text(), "columns": columns, "rows": dice.rows(20), "number_formats": dice.texts(6), "totals_row": dice.texts(2),
                    "formulas": [{ "cell": "B2", "formula": "=A2*2" }, { "cell": dice.text(), "formula": dice.text() }], "frozen_header": dice.roll(2) == 0 })
            })
            .collect();
        let book: xlsx::Book =
            serde_json::from_value(serde_json::json!({ "title": dice.text(), "sheets": sheets })).unwrap();
        for (ending, made) in
            [("docx", docx::write(&document)), ("pdf", pdf::write(&document)), ("xlsx", xlsx::write(&book))]
        {
            let bytes = match made {
                Ok(bytes) => bytes,
                Err(why) => {
                    assert!(why.0.len() > 10, "{number} {ending}: {}", why.0);
                    continue;
                }
            };
            if number % 6 == 0 {
                let file = folder.join(format!("{number}.{ending}"));
                fs::write(&file, bytes).unwrap();
                let (fine, text) = read(&file);
                assert!(fine || text.contains("NoText"), "{number} {ending}: {text}");
            }
        }
    }
}
