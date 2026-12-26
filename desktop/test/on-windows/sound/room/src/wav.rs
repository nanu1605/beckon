//! Reads and writes the simplest kind of sound file.

use std::{fs, io, path::Path};

fn broken(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("not a WAV file that this tool can read: {what}"))
}

/// The samples, mixed down to one channel, and their rate.
pub fn read(path: &Path) -> io::Result<(Vec<f32>, usize)> {
    let file = fs::read(path)?;
    if file.len() < 12 || &file[..4] != b"RIFF" || &file[8..12] != b"WAVE" {
        return Err(broken("no RIFF header"));
    }
    let (mut at, mut format) = (12, None);
    while at + 8 <= file.len() {
        let size = u32::from_le_bytes(file[at + 4..at + 8].try_into().unwrap()) as usize;
        let body = &file[at + 8..(at + 8 + size).min(file.len())];
        let word = |i: usize| {
            body.get(i..i + 2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize).ok_or_else(|| broken("too short"))
        };
        match &file[at..at + 4] {
            b"fmt " => format = Some((word(0)?, word(2)?, word(4)? | word(6)? << 16, word(14)?)),
            b"data" => {
                let (kind, channels, rate, bits) = format.ok_or_else(|| broken("no format"))?;
                let samples: Vec<f32> = match (kind, bits) {
                    (1 | 0xfffe, 16) => {
                        body.as_chunks().0.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32_768.0).collect()
                    }
                    (3, 32) => body.as_chunks().0.iter().map(|b| f32::from_le_bytes(*b)).collect(),
                    _ => return Err(broken("only 16 bit numbers and 32 bit floats")),
                };
                if channels == 0 || rate == 0 {
                    return Err(broken("no channels or no rate"));
                }
                return Ok((
                    samples.chunks(channels).map(|frame| frame.iter().sum::<f32>() / frame.len() as f32).collect(),
                    rate,
                ));
            }
            _ => {}
        }
        at += 8 + size + size % 2;
    }
    Err(broken("no sound in it"))
}

/// Writes one channel with 16 bits.
pub fn write(path: &Path, samples: &[f32], rate: usize) -> io::Result<()> {
    let size = samples.len() as u32 * 2;
    let mut file = Vec::with_capacity(44 + size as usize);
    file.extend(b"RIFF");
    file.extend((36 + size).to_le_bytes());
    file.extend(b"WAVEfmt ");
    file.extend(16u32.to_le_bytes());
    file.extend([1u16, 1].iter().flat_map(|v| v.to_le_bytes()));
    file.extend([rate as u32, rate as u32 * 2].iter().flat_map(|v| v.to_le_bytes()));
    file.extend([2u16, 16].iter().flat_map(|v| v.to_le_bytes()));
    file.extend(b"data");
    file.extend(size.to_le_bytes());
    file.extend(samples.iter().flat_map(|s| ((s.clamp(-1.0, 1.0) * 32_767.0).round() as i16).to_le_bytes()));
    fs::write(path, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_written_can_be_read() {
        let path = std::env::temp_dir().join(format!("room-{}.wav", std::process::id()));
        write(&path, &[0.0, 0.5, -0.5, 1.0, -1.0], 16_000).unwrap();
        let (samples, rate) = read(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(rate, 16_000);
        assert!(samples.iter().zip([0.0, 0.5, -0.5, 1.0, -1.0]).all(|(a, b)| (a - b).abs() < 0.0001));
    }
}
