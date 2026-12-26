//! A network of the self-play without ONNX Runtime: its file is read here and its answers are
//! those of any other program that multiplies the same numbers.

use poker_policy::features::{ACTION_COUNT, FEATURE_COUNT};

/// The outputs that are added up at once. So many numbers stay in the registers.
const TILE: usize = 32;
type Tile = [f32; TILE];

/// One fully connected layer.
struct Layer {
    outputs: usize,
    inputs: usize,
    /// For each tile of outputs, what each input adds to them. All that belongs to a tile is
    /// together, and what an input that is zero would add, which are most of them, is not
    /// even read. The last tile may have more outputs than there are: nothing is added to them.
    weights: Vec<Tile>,
    bias: Vec<Tile>,
}

pub struct Network {
    scale: f32,
    layers: Vec<Layer>,
}

/// The inputs of some rows that are not zero, and what they are.
#[derive(Default)]
struct Active {
    of: Vec<(u32, f32)>,
    /// Where those of each row end.
    ends: Vec<usize>,
}

impl Network {
    pub fn read(file: &[u8]) -> Result<Self, String> {
        let (scale, layers) = crate::onnx::read(file)?;
        let mut inputs = FEATURE_COUNT;
        let mut read = Vec::with_capacity(layers.len());
        for (outputs, weights, bias) in layers {
            if weights.len() != inputs * outputs {
                return Err("the layers of the network do not fit".to_owned());
            }
            read.push(Layer::new(inputs, outputs, &weights, &bias));
            inputs = outputs;
        }
        if inputs != ACTION_COUNT {
            return Err("the network is for other decisions".to_owned());
        }
        Ok(Self {
            scale,
            layers: read,
        })
    }

    /// The logits of all the actions in each of these decisions.
    pub fn infer(&self, features: &[u8]) -> Vec<f32> {
        let rows = features.len() / FEATURE_COUNT;
        let mut active = Active::default();
        let mut values = Vec::new();
        for (number, layer) in self.layers.iter().enumerate() {
            active.of.clear();
            active.ends.clear();
            let mut shared = Vec::new();
            if number == 0 {
                shared = self.shared(features);
                let mut same = [false; FEATURE_COUNT];
                for (at, _) in &shared {
                    same[*at as usize] = true;
                }
                for row in features.chunks_exact(FEATURE_COUNT) {
                    let seen = row.iter().zip(&same).enumerate();
                    let seen = seen.filter(|(_, (byte, same))| **byte != 0 && !**same);
                    let seen = seen.map(|(at, (byte, _))| (at as u32, self.input(*byte)));
                    active.of.extend(seen);
                    active.ends.push(active.of.len());
                }
            } else {
                for row in values.chunks_exact(layer.inputs) {
                    let seen = row.iter().enumerate().filter(|(_, value)| **value > 0.0);
                    active
                        .of
                        .extend(seen.map(|(at, value)| (at as u32, *value)));
                    active.ends.push(active.of.len());
                }
            }
            values = layer.run(&shared, &active, rows);
        }
        values
    }

    fn input(&self, byte: u8) -> f32 {
        f32::from(byte) * self.scale
    }

    /// Of the inputs that are not zero, those that are the same in all the rows. In a river
    /// only what depends on the two cards changes, and that is one input in ten.
    fn shared(&self, features: &[u8]) -> Vec<(u32, f32)> {
        let mut rows = features.chunks_exact(FEATURE_COUNT);
        let Some(first) = rows.next() else {
            return Vec::new();
        };
        let mut changes = [0u8; FEATURE_COUNT];
        for row in rows {
            for (changes, (byte, first)) in changes.iter_mut().zip(row.iter().zip(first)) {
                *changes |= byte ^ first;
            }
        }
        let same = first.iter().zip(&changes).enumerate();
        same.filter(|(_, (byte, changes))| **byte != 0 && **changes == 0)
            .map(|(at, (byte, _))| (at as u32, self.input(*byte)))
            .collect()
    }
}

impl Layer {
    fn new(inputs: usize, outputs: usize, by_input: &[f32], bias: &[f32]) -> Self {
        let tiles = outputs.div_ceil(TILE);
        let tile = |from: &[f32], start: usize| -> Tile {
            std::array::from_fn(|place| from.get(start + place).copied().unwrap_or(0.0))
        };
        let of_input = |tile_number: usize, input: usize| {
            tile(&by_input[input * outputs..][..outputs], tile_number * TILE)
        };
        Self {
            outputs,
            inputs,
            weights: (0..tiles)
                .flat_map(|tile| (0..inputs).map(move |input| of_input(tile, input)))
                .collect(),
            bias: (0..tiles).map(|number| tile(bias, number * TILE)).collect(),
        }
    }

    /// The outputs for each row of inputs. All of them have those that are `shared` too.
    fn run(&self, shared: &[(u32, f32)], active: &Active, rows: usize) -> Vec<f32> {
        let mut out = vec![0.0f32; rows * self.outputs];
        let tiles = self.weights.chunks_exact(self.inputs).zip(&self.bias);
        for (number, (weights, bias)) in tiles.enumerate() {
            let start = number * TILE;
            let width = TILE.min(self.outputs - start);
            let begins = add(bias, weights, shared);
            let mut from = 0;
            for (out, end) in out.chunks_exact_mut(self.outputs).zip(&active.ends) {
                let sums = add(&begins, weights, &active.of[from..*end]);
                out[start..start + width].copy_from_slice(&sums[..width]);
                from = *end;
            }
        }
        out
    }
}

/// `sums` and what each of these inputs adds.
#[inline(always)]
fn add(sums: &Tile, weights: &[Tile], inputs: &[(u32, f32)]) -> Tile {
    let mut sums = *sums;
    for (input, value) in inputs {
        for (sum, weight) in sums.iter_mut().zip(&weights[*input as usize]) {
            *sum += value * weight;
        }
    }
    sums
}
