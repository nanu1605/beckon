//! The echo canceller of WebRTC, put together from its parts. As a whole, it only gives its result. Its parts also give what is left after
//! its first step, and there the user's voice is still whole: the second step takes away a lot of it while the assistant speaks. So
//! `over` can tell much earlier that somebody speaks. What comes out at the end is the same as from the whole one.

use sonora::high_pass_filter::HighPassFilter;
use sonora_aec3::{
    block::Block, block_framer::BlockFramer, block_processor::BlockProcessor, config::EchoCanceller3Config,
    frame_blocker::FrameBlocker,
};

use crate::rate::{BLOCK, RATE};

/// It takes 5 ms at a time, and works with other blocks inside.
const HALF: usize = BLOCK / 2;
/// Its samples are as large as those with 16 bits. From this one on, the microphone is overdriven.
const FULL: f32 = 32_768.0;
const OVERDRIVEN: f32 = 32_700.0;
/// In perfect silence, its numbers get so small that a processor needs eight times as long for them. So it always gets a hiss, 130 decibels
/// below the loudest sound. Nobody hears that.
const HISS: f32 = 0.01;

pub struct Canceller {
    processor: BlockProcessor,
    /// Takes away what is deeper than any voice.
    deep: HighPassFilter,
    played: FrameBlocker,
    heard: FrameBlocker,
    left: BlockFramer,
    first: BlockFramer,
    /// One frequency band with one channel, and the same as a block.
    half: Vec<Vec<Vec<f32>>>,
    block: Block,
    first_block: Block,
    whole: Vec<Vec<f32>>,
    seed: u32,
}

impl Default for Canceller {
    fn default() -> Self {
        let mut tuning = EchoCanceller3Config::default();
        // Usually, it lets a voice that begins through only little by little. Here the assistant has to fall silent soon.
        tuning.suppressor.normal_tuning.max_inc_factor = 4.0;
        tuning.suppressor.nearend_tuning.max_inc_factor = 4.0;
        tuning.suppressor.floor_first_increase = 0.001;
        tuning.filter.export_linear_aec_output = true;
        Self {
            processor: BlockProcessor::new(&tuning, RATE as usize, 1, 1),
            deep: HighPassFilter::new(RATE.cast_signed(), 1),
            played: FrameBlocker::new(1, 1),
            heard: FrameBlocker::new(1, 1),
            left: BlockFramer::new(1, 1),
            first: BlockFramer::new(1, 1),
            half: vec![vec![vec![0.0; HALF]]],
            block: Block::new(1, 1),
            first_block: Block::new(1, 1),
            whole: vec![vec![0.0; BLOCK]],
            seed: 1,
        }
    }
}

impl Canceller {
    /// The next 10 ms that are played. They have to come before the microphone can hear them.
    pub fn play(&mut self, sound: &[f32; BLOCK]) {
        for part in sound.as_chunks::<HALF>().0 {
            for (slot, sample) in self.half[0][0].iter_mut().zip(part) {
                *slot = sample * FULL + hiss(&mut self.seed);
            }
            self.played.insert_owned_sub_frame_and_extract_block(&self.half, &mut self.block);
            self.processor.buffer_render(&self.block);
        }
        if self.played.is_block_available() {
            self.played.extract_block(&mut self.block);
            self.processor.buffer_render(&self.block);
        }
    }

    /// Takes the echo out of the next 10 ms from the microphone, and gives what was left of them after the first step.
    pub fn remove(&mut self, sound: &mut [f32; BLOCK]) -> [f32; BLOCK] {
        for (slot, sample) in self.whole[0].iter_mut().zip(&*sound) {
            *slot = sample * FULL + hiss(&mut self.seed);
        }
        let overdriven = self.whole[0].iter().any(|sample| sample.abs() >= OVERDRIVEN);
        self.deep.process_channels(&mut self.whole);
        let mut first = [0.0; BLOCK];
        for (number, (left, first)) in
            sound.as_chunks_mut::<HALF>().0.iter_mut().zip(first.as_chunks_mut::<HALF>().0).enumerate()
        {
            self.half[0][0].copy_from_slice(&self.whole[0][number * HALF..][..HALF]);
            self.heard.insert_owned_sub_frame_and_extract_block(&self.half, &mut self.block);
            self.processor.process_capture(false, overdriven, Some(&mut self.first_block), &mut self.block);
            self.left.insert_block_and_extract_sub_frame(&self.block, &mut self.half);
            *left = scaled(&self.half[0][0]);
            self.first.insert_block_and_extract_sub_frame(&self.first_block, &mut self.half);
            *first = scaled(&self.half[0][0]);
        }
        if self.heard.is_block_available() {
            self.heard.extract_block(&mut self.block);
            self.processor.process_capture(false, overdriven, Some(&mut self.first_block), &mut self.block);
            self.left.insert_block(&self.block);
            self.first.insert_block(&self.first_block);
        }
        first
    }
}

#[expect(clippy::cast_precision_loss, reason = "a small number")]
fn hiss(seed: &mut u32) -> f32 {
    *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    ((*seed >> 16) as f32 / 32_768.0 - 1.0) * HISS
}

fn scaled(half: &[f32]) -> [f32; HALF] {
    std::array::from_fn(|i| half[i] / FULL)
}

#[cfg(test)]
mod tests {
    use sonora::{AudioProcessing, Config, StreamConfig, config::EchoCanceller};

    use super::*;

    /// Any sound that is not the same twice, and never louder than `loud`.
    fn sound(seed: &mut u32, loud: f32) -> [f32; BLOCK] {
        std::array::from_fn(|_| {
            *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            #[expect(clippy::cast_precision_loss, reason = "a small number")]
            let sample = (*seed >> 16) as f32 / 32_768.0 - 1.0;
            sample * loud
        })
    }

    #[test]
    fn it_gives_the_same_as_the_whole_one_and_the_voice_is_still_in_the_first_step() {
        let mut tuning = EchoCanceller3Config::default();
        tuning.suppressor.normal_tuning.max_inc_factor = 4.0;
        tuning.suppressor.nearend_tuning.max_inc_factor = 4.0;
        tuning.suppressor.floor_first_increase = 0.001;
        let mut whole = AudioProcessing::builder()
            .config(Config { echo_canceller: Some(EchoCanceller::default()), ..Config::default() })
            .capture_config(StreamConfig::new(RATE, 1))
            .render_config(StreamConfig::new(RATE, 1))
            .echo_canceller3_config(tuning)
            .build();
        let mut parts = Canceller::default();
        let (mut seed, mut before) = (7, [0.0; BLOCK]);
        let (mut left, mut first, mut voice) = (0.0, 0.0, 0.0);
        let (mut all, mut away) = (0.0, 0.0);
        for block in 0..800 {
            // The loudspeaker, its echo 10 ms later, and from the sixth second on somebody who is quieter than that.
            let played = sound(&mut seed, 0.3);
            let user = sound(&mut seed, if block < 600 { 0.0 } else { 0.05 });
            let heard: [f32; BLOCK] = std::array::from_fn(|i| before[i] * 0.5 + user[i]);
            before = played;
            let (mut one, mut same) = (heard, [0.0; BLOCK]);
            whole.process_render_f32(&[&played], &mut [&mut same]).unwrap();
            whole.process_capture_f32(&[&heard], &mut [&mut same]).unwrap();
            parts.play(&played);
            let after_one_step = parts.remove(&mut one);
            let power = |sound: &[f32; BLOCK]| sound.iter().map(|sample| sample * sample).sum::<f32>();
            all += power(&same);
            away += power(&std::array::from_fn(|i| one[i] - same[i]));
            if block >= 700 {
                (left, first, voice) = (left + power(&one), first + power(&after_one_step), voice + power(&user));
            }
        }
        // Only the hiss makes a difference.
        assert!(away < all * 1e-2, "{away} of {all}");
        assert!(first > voice * 0.7 && first < voice * 2.0, "{first} of {voice}");
        assert!(left < first * 0.5, "the second step takes away a lot: {left} of {first}");
    }
}
