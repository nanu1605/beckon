//! What each of the two says about themselves in the first run (spec 16.4). `samples/README.md` says where it comes from.

use std::time::Duration;

use beckon_protocol::protocol::Character;

const STERLING: &[u8] = include_bytes!("../samples/sterling.pcm");
const VESPER: &[u8] = include_bytes!("../samples/vesper.pcm");
/// Bytes of one millisecond, as the server sends it too (8.2).
const BYTES_A_MS: usize = 48;

/// The sound: 24,000 samples a second, 16 bits, mono.
pub fn of(who: Character) -> &'static [u8] {
    if who == Character::Vesper { VESPER } else { STERLING }
}

/// How long it takes.
pub fn lasts(who: Character) -> Duration {
    Duration::from_millis((of(who).len() / BYTES_A_MS) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_say_something_short() {
        for who in [Character::Sterling, Character::Vesper] {
            assert!(of(who).len().is_multiple_of(2));
            assert!((3..8).contains(&lasts(who).as_secs()), "{who:?}");
            let loudest =
                of(who).as_chunks::<2>().0.iter().map(|sample| i16::from_le_bytes(*sample).unsigned_abs()).max();
            assert!(loudest.is_some_and(|loudest| loudest > 5_000));
        }
        assert_ne!(of(Character::Sterling), of(Character::Vesper));
    }
}
