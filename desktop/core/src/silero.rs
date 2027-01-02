//! The speech detection model Silero VAD 6.3 for 16 kHz, worked out by hand: how strong each pitch is, four small
//! convolutions, one memory cell. The weights are the official file, unchanged (MIT licence, `model/`). In 105 minutes of
//! mixed sound, no result was more than 0.0001 away from that of ONNX Runtime, whose library alone has 17 MB.

/// The model judges 32 ms at a time.
pub const WINDOW: usize = 512;
/// The end of the window before, which the model wants in front of each new one.
const CONTEXT: usize = 64;
const PITCHES: usize = 129;
const CELLS: usize = 128;

const FILE: &[u8] = include_bytes!("../model/silero_vad_16k.safetensors");

pub struct Silero {
    waves: Vec<f32>,
    convolutions: [Convolution; 4],
    from_sound: Vec<f32>,
    from_memory: Vec<f32>,
    gate_bias: Vec<f32>,
    last: Vec<f32>,
    last_bias: f32,
    /// 64 samples of context, 512 new ones, 64 mirrored ones.
    sound: [f32; CONTEXT + WINDOW + CONTEXT],
    hidden: [f32; CELLS],
    memory: [f32; CELLS],
}

/// Weights as [to][tap][from], so that every sum runs over numbers that lie side by side.
struct Convolution {
    weights: Vec<f32>,
    bias: Vec<f32>,
    from: usize,
    stride: usize,
}

impl Silero {
    pub fn new() -> Self {
        let bias = numbers("lstm_cell.bias_ih").into_iter().zip(numbers("lstm_cell.bias_hh"));
        Self {
            waves: numbers("stft_conv.weight"),
            convolutions: [(1, 1), (2, 2), (3, 2), (4, 1)].map(|(n, stride)| Convolution::new(n, stride)),
            from_sound: numbers("lstm_cell.weight_ih"),
            from_memory: numbers("lstm_cell.weight_hh"),
            gate_bias: bias.map(|(a, b)| a + b).collect(),
            last: numbers("final_conv.weight"),
            last_bias: numbers("final_conv.bias")[0],
            sound: [0.0; CONTEXT + WINDOW + CONTEXT],
            hidden: [0.0; CELLS],
            memory: [0.0; CELLS],
        }
    }

    /// Forgets everything heard so far. For when the microphone opens, not between two sentences.
    pub fn reset(&mut self) {
        self.sound.fill(0.0);
        self.hidden.fill(0.0);
        self.memory.fill(0.0);
    }

    /// Takes the next 32 ms, with samples between -1 and 1, and gives the probability that somebody speaks in them.
    pub fn hear(&mut self, window: &[f32; WINDOW]) -> f32 {
        self.sound.copy_within(WINDOW..WINDOW + CONTEXT, 0);
        self.sound[CONTEXT..CONTEXT + WINDOW].copy_from_slice(window);
        for i in 0..CONTEXT {
            self.sound[CONTEXT + WINDOW + i] = self.sound[CONTEXT + WINDOW - 2 - i];
        }

        // Four pieces of 16 ms that overlap. How strong is each pitch in them?
        let strength = |step: usize| {
            let piece = &self.sound[step * 128..step * 128 + 256];
            let part = |wave: usize| dot(&self.waves[wave * 256..(wave + 1) * 256], piece);
            (0..PITCHES).map(|pitch| (part(pitch).powi(2) + part(PITCHES + pitch).powi(2)).sqrt()).collect()
        };
        let steps = self.convolutions.iter().fold((0..4).map(strength).collect(), |steps: Vec<_>, c| c.apply(&steps));

        // An LSTM cell: what is let in, what is kept, what is new, what is let out.
        let gate = |n: usize, cell: usize| {
            let row = n * CELLS + cell;
            let range = row * CELLS..(row + 1) * CELLS;
            dot(&self.from_sound[range.clone()], &steps[0])
                + dot(&self.from_memory[range], &self.hidden)
                + self.gate_bias[row]
        };
        let mut hidden = [0.0; CELLS];
        for (cell, (memory, hidden)) in self.memory.iter_mut().zip(&mut hidden).enumerate() {
            *memory = sigmoid(gate(1, cell)) * *memory + sigmoid(gate(0, cell)) * gate(2, cell).tanh();
            *hidden = sigmoid(gate(3, cell)) * memory.tanh();
        }
        self.hidden = hidden;
        sigmoid(dot(&self.last, &hidden.map(|h| h.max(0.0))) + self.last_bias)
    }
}

impl Default for Silero {
    fn default() -> Self {
        Self::new()
    }
}

impl Convolution {
    fn new(n: usize, stride: usize) -> Self {
        let (given, bias) = (numbers(&format!("conv{n}.weight")), numbers(&format!("conv{n}.bias")));
        let from = given.len() / bias.len() / 3;
        // The file has them as [to][from][tap].
        let mut weights = vec![0.0; given.len()];
        for (i, weight) in given.into_iter().enumerate() {
            weights[(i / 3 / from * 3 + i % 3) * from + i / 3 % from] = weight;
        }
        Self { weights, bias, from, stride }
    }

    /// Three taps, silence before the first step and after the last one. Negative results become 0.
    fn apply(&self, steps: &[Vec<f32>]) -> Vec<Vec<f32>> {
        let at = |step: usize| {
            let sum = |to: usize| -> f32 {
                let taps = (0..3).filter_map(|tap| Some((tap, steps.get((step + tap).checked_sub(1)?)?)));
                taps.map(|(tap, values)| dot(&self.weights[(to * 3 + tap) * self.from..][..self.from], values)).sum()
            };
            self.bias.iter().enumerate().map(|(to, bias)| (bias + sum(to)).max(0.0)).collect()
        };
        (0..steps.len()).step_by(self.stride).map(at).collect()
    }
}

fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

/// Adds up in 16 lanes, because the processor can do several at once.
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let ((a, a_rest), (b, b_rest)) = (a.as_chunks::<16>(), b.as_chunks::<16>());
    let mut lanes = [0.0; 16];
    for (a, b) in a.iter().zip(b) {
        for i in 0..16 {
            lanes[i] += a[i] * b[i];
        }
    }
    lanes.iter().sum::<f32>() + a_rest.iter().zip(b_rest).map(|(a, b)| a * b).sum::<f32>()
}

/// Reads one list from the file: 8 bytes with the length of the header, the header as JSON, then all the numbers.
fn numbers(name: &str) -> Vec<f32> {
    let list = || {
        let (length, rest) = FILE.split_first_chunk::<8>()?;
        let (header, data) = rest.split_at_checked(u64::from_le_bytes(*length).try_into().ok()?)?;
        let (_, entry) = str::from_utf8(header).ok()?.split_once(&format!("\"{name}\":"))?;
        let (from, to) = entry.split_once("\"data_offsets\":[")?.1.split_once(']')?.0.split_once(',')?;
        let bytes = data.get(from.parse().ok()?..to.parse().ok()?)?;
        Some(bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect())
    };
    list().expect("the file of the model is built in and always the same")
}

#[cfg(test)]
pub(crate) mod tests {
    use std::f64::consts::PI;

    use super::*;

    const MS: usize = 16;

    /// A made-up voice: a buzz through three resonances that glide from vowel to vowel, one syllable of 180 ms for each. The
    /// model takes it for speech, so no recording of a person is needed.
    pub(crate) fn say(vowels: &str, level: f64) -> Vec<i16> {
        say_as(130.0, 1.0, vowels, level)
    }

    /// The same as another person: how high the voice is, and how much smaller the throat.
    #[expect(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a test")]
    pub(crate) fn say_as(height: f64, smaller: f64, vowels: &str, level: f64) -> Vec<i16> {
        let shape = |i: usize| match vowels.as_bytes()[i.min(vowels.len() - 1)] {
            b'a' => [700.0, 1200.0, 2600.0],
            b'e' => [450.0, 1900.0, 2600.0],
            b'i' => [300.0, 2300.0, 3000.0],
            b'o' => [480.0, 950.0, 2500.0],
            _ => [320.0, 900.0, 2400.0],
        };
        let (mut phase, mut past) = (0.0, [[0.0f64; 2]; 3]);
        let sound: Vec<f64> = (0..vowels.len() * 180 * MS)
            .map(|i| {
                let at = i as f64 / (180 * MS) as f64;
                let glide = ((at.fract() - 0.6) / 0.4).max(0.0);
                phase += height * (1.0 + 0.12 * (2.0 * PI * 2.5 * i as f64 / 16000.0).sin()) / 16000.0;
                let mut x = 0.0;
                if phase >= 1.0 {
                    phase -= 1.0;
                    x = 1.0;
                }
                for (n, past) in past.iter_mut().enumerate() {
                    let (a, b) = (shape(at as usize)[n], shape(at as usize + 1)[n]);
                    let (pitch, narrow) =
                        ((a + (b - a) * glide) * smaller, (-PI * (80.0 + 40.0 * n as f64) / 16000.0).exp());
                    let next =
                        x + 2.0 * narrow * (2.0 * PI * pitch / 16000.0).cos() * past[0] - narrow * narrow * past[1];
                    *past = [next, past[0]];
                    x = next * (1.0 - narrow) * 2.0;
                }
                x * (0.35 + 0.65 * (PI * at.fract()).sin())
            })
            .collect();
        let loudest = sound.iter().fold(0.0f64, |m, s| m.max(s.abs()));
        sound.iter().map(|s| (s / loudest * level * 32767.0).round() as i16).collect()
    }

    /// The faint noise of a room, at -70 decibels.
    pub(crate) fn quiet(ms: usize) -> Vec<i16> {
        let count = u32::try_from(ms * MS).unwrap();
        (0..count).map(|i| i16::try_from(i.wrapping_mul(2_654_435_761) >> 28).unwrap() - 8).collect()
    }

    #[test]
    fn it_gives_the_same_as_onnx_runtime() {
        // What Microsoft's ONNX Runtime 1.32.0 gives for the same sound.
        let expected = include!("silero_expected.in");
        let sound = [quiet(500), say("aiueo", 0.3), quiet(1000)].concat();
        let mut model = Silero::new();
        for (i, (window, expected)) in sound.as_chunks::<WINDOW>().0.iter().zip(expected).enumerate() {
            let got = model.hear(&window.map(|s| f32::from(s) / 32768.0));
            // The sound itself may differ by a rounding between two systems, hence not closer.
            assert!((got - expected).abs() < 0.002, "window {i}: {got} instead of {expected}");
        }
    }
}
