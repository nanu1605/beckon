//! Plain text files in whatever way they are written: UTF-8, UTF-16, or the old code page of the PC.

use super::{Problem, Text};
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, WINDOWS_1252};

pub fn read(bytes: &[u8]) -> Result<Text, Problem> {
    let text = decode(bytes, code_page())?;
    Ok(Text { text: text.replace("\r\n", "\n"), parts: 1, ..Text::default() })
}

/// The mark at the start decides, then whether it is flawless UTF-8, then whether every other byte is empty. What is left is
/// the old code page.
pub fn decode(bytes: &[u8], old: &'static Encoding) -> Result<String, Problem> {
    if let Some((encoding, mark)) = Encoding::for_bom(bytes) {
        return Ok(encoding.decode_without_bom_handling(&bytes[mark..]).0.into_owned());
    }
    if bytes.contains(&0) {
        // Text in UTF-16 without a mark: only every other byte is ever empty. Anything else with empty bytes in it is no text.
        let empty = |from: usize| bytes.iter().skip(from).step_by(2).filter(|b| **b == 0).count();
        let encoding = match (empty(0), empty(1)) {
            (0, 1..) => UTF_16LE,
            (1.., 0) => UTF_16BE,
            _ => return Err(Problem::NoText),
        };
        let (text, _, wrong) = encoding.decode(bytes);
        let odd = text.chars().filter(|c| c.is_control() && !c.is_whitespace()).count();
        return if wrong || odd * 100 > text.chars().count() { Err(Problem::NoText) } else { Ok(text.into_owned()) };
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Ok(text.to_owned()),
        // A file that is cut off in the middle of a letter is still UTF-8.
        Err(e) if e.error_len().is_none() => Ok(String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned()),
        Err(_) => Ok(old.decode_without_bom_handling(bytes).0.into_owned()),
    }
}

#[cfg(windows)]
fn code_page() -> &'static Encoding {
    // SAFETY: only asks for a number.
    let page = unsafe { windows::Win32::Globalization::GetACP() };
    match page {
        874 => encoding_rs::WINDOWS_874,
        932 => encoding_rs::SHIFT_JIS,
        936 => encoding_rs::GBK,
        949 => encoding_rs::EUC_KR,
        950 => encoding_rs::BIG5,
        1250 => encoding_rs::WINDOWS_1250,
        1251 => encoding_rs::WINDOWS_1251,
        1253 => encoding_rs::WINDOWS_1253,
        1254 => encoding_rs::WINDOWS_1254,
        1255 => encoding_rs::WINDOWS_1255,
        1256 => encoding_rs::WINDOWS_1256,
        1257 => encoding_rs::WINDOWS_1257,
        1258 => encoding_rs::WINDOWS_1258,
        // 65001 is UTF-8, and this text is none.
        _ => WINDOWS_1252,
    }
}

#[cfg(not(windows))]
fn code_page() -> &'static Encoding {
    WINDOWS_1252
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = "कुल ₹1,25,000 – “done”\r\n";

    #[test]
    fn every_way_to_write_hindi() {
        let le: Vec<u8> = LINE.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let be: Vec<u8> = LINE.encode_utf16().flat_map(u16::to_be_bytes).collect();
        assert_eq!(decode(LINE.as_bytes(), WINDOWS_1252).unwrap(), LINE);
        assert_eq!(decode(&[b"\xEF\xBB\xBF", LINE.as_bytes()].concat(), WINDOWS_1252).unwrap(), LINE);
        assert_eq!(decode(&[b"\xFF\xFE", le.as_slice()].concat(), WINDOWS_1252).unwrap(), LINE);
        assert_eq!(decode(&[b"\xFE\xFF", be.as_slice()].concat(), WINDOWS_1252).unwrap(), LINE);
    }

    #[test]
    fn utf_16_without_a_mark() {
        for text in ["Name,Amount\r\nAsha,1200\r\n", LINE] {
            let le: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let be: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
            assert_eq!(decode(&le, WINDOWS_1252).unwrap(), text);
            assert_eq!(decode(&be, WINDOWS_1252).unwrap(), text);
        }
    }

    #[test]
    fn the_old_code_page() {
        assert_eq!(decode(b"\x93caf\xE9\x94 \x80 5", WINDOWS_1252).unwrap(), "“café” € 5");
    }

    #[test]
    fn a_program_is_no_text() {
        assert_eq!(
            decode(b"MZ\x90\0\x03\0\0\0\x04\0\0\0\xFF\xFF\0\0\xB8\0\0\0\0\0\0\0@\0\0\0\0\0", WINDOWS_1252),
            Err(Problem::NoText)
        );
    }

    #[test]
    fn a_file_that_is_cut_off_inside_a_letter() {
        let bytes = "यह".as_bytes();
        assert_eq!(decode(&bytes[..bytes.len() - 1], WINDOWS_1252).unwrap(), "य");
    }
}
