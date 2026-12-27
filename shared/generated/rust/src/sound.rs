// Generated from shared/protocol by "npm run generate" in shared/. Do not edit.

use crate::protocol::Codec;

/// A piece of sound on the connection between an app and the server (8.2). It is binary: a head of fixed length, and after it the sound. In a number, the highest byte comes first.
#[derive(Clone, PartialEq)]
pub struct SoundFrame {
    /// The conversation. Its id has to be a UUID.
    pub session_id: String,
    /// The turn that it belongs to.
    pub turn: u32,
    /// Number of the piece within the conversation, counted from 0, for each direction by itself.
    pub number: u32,
    /// How the sound is packed.
    pub codec: Codec,
    /// From the app: nobody speaks in this piece, as far as the app can tell. The user may have finished.
    pub quiet: bool,
    /// From the server: a few words that were spoken beforehand. The answer itself still follows.
    pub first_words: bool,
    pub sound: Vec<u8>,
}

const HEAD: usize = 28;

fn number_at(bytes: &[u8], at: usize) -> u32 {
    bytes[at..at + 4].iter().fold(0, |number, byte| number << 8 | u32::from(*byte))
}

impl SoundFrame {
    /// Nothing if the id of the conversation is no UUID, or if the codec is unknown.
    pub fn pack(&self) -> Option<Vec<u8>> {
        let id: Vec<u8> = self.session_id.bytes().filter(|c| *c != b'-').collect();
        if id.len() != 32 {
            return None;
        }
        let mut bytes = vec![0; HEAD];
        bytes[0] = 1;
        bytes[1] = match self.codec {
            Codec::Pcm16 => 1,
            Codec::Opus => 2,
            Codec::Unknown => return None,
        };
        bytes[2] = u8::from(self.quiet) | u8::from(self.first_words) << 1;
        for (i, pair) in id.chunks(2).enumerate() {
            bytes[4 + i] = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
        }
        bytes[20..24].copy_from_slice(&self.turn.to_be_bytes());
        bytes[24..28].copy_from_slice(&self.number.to_be_bytes());
        bytes.extend_from_slice(&self.sound);
        Some(bytes)
    }

    /// Nothing if this is no piece of sound, or one of a kind that this version does not know.
    pub fn read(bytes: &[u8]) -> Option<Self> {
        if bytes.len() <= HEAD || bytes[0] != 1 {
            return None;
        }
        let codec = match bytes[1] {
            1 => Codec::Pcm16,
            2 => Codec::Opus,
            _ => return None,
        };
        let hex: String = bytes[4..20].iter().map(|byte| format!("{byte:02x}")).collect();
        let flags = bytes[2];
        Some(Self {
            session_id: [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-"),
            turn: number_at(bytes, 20),
            number: number_at(bytes, 24),
            codec,
            quiet: flags & 1 != 0,
            first_words: flags & 2 != 0,
            sound: bytes[HEAD..].to_vec(),
        })
    }
}

impl std::fmt::Debug for SoundFrame {
    /// Shows where it belongs, and never what can be heard in it (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "SoundFrame({}, {})", self.turn, self.number)
    }
}
