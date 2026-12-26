//! Reads the only kind of ONNX file that `selfplay/export.py` writes.

use std::collections::HashMap;

/// The number that the inputs are multiplied by and, for each layer, how many outputs it has,
/// its weights input by input, and what is added to each output.
pub type Layers = (f32, Vec<(usize, Vec<f32>, Vec<f32>)>);

/// One field of a protobuf message.
enum Field<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}

type Message<'a> = HashMap<u64, Vec<Field<'a>>>;

fn number(bytes: &mut &[u8]) -> Option<u64> {
    let (mut value, mut shift) = (0u64, 0);
    loop {
        let (byte, rest) = bytes.split_first()?;
        *bytes = rest;
        value |= u64::from(byte & 127).checked_shl(shift)?;
        if *byte < 128 {
            return Some(value);
        }
        shift += 7;
    }
}

fn message(mut bytes: &[u8]) -> Option<Message<'_>> {
    let mut found = Message::new();
    while !bytes.is_empty() {
        let key = number(&mut bytes)?;
        let field = match key & 7 {
            0 => Field::Number(number(&mut bytes)?),
            kind => {
                let size = match kind {
                    2 => usize::try_from(number(&mut bytes)?).ok()?,
                    1 => 8,
                    5 => 4,
                    _ => return None,
                };
                let (value, rest) = bytes.split_at_checked(size)?;
                bytes = rest;
                Field::Bytes(value)
            }
        };
        found.entry(key >> 3).or_default().push(field);
    }
    Some(found)
}

fn bytes<'a>(message: &Message<'a>, field: u64) -> Vec<&'a [u8]> {
    let values = message.get(&field).into_iter().flatten();
    values
        .filter_map(|value| match value {
            Field::Bytes(bytes) => Some(*bytes),
            Field::Number(_) => None,
        })
        .collect()
}

fn numbers(message: &Message<'_>, field: u64) -> Vec<u64> {
    let values = message.get(&field).into_iter().flatten();
    values
        .filter_map(|value| match value {
            Field::Number(number) => Some(*number),
            Field::Bytes(_) => None,
        })
        .collect()
}

pub fn read(file: &[u8]) -> Result<Layers, String> {
    layers(file)
        .ok_or_else(|| "this is not a network that selfplay/export.py has written".to_owned())
}

fn layers(file: &[u8]) -> Option<Layers> {
    let model = message(file)?;
    let graph = message(bytes(&model, 7).first()?)?;
    let nodes: Vec<Message<'_>> = bytes(&graph, 1)
        .into_iter()
        .map(message)
        .collect::<Option<_>>()?;
    let kinds: Vec<&[u8]> = nodes
        .iter()
        .map(|node| bytes(node, 4).first().copied())
        .collect::<Option<_>>()?;
    let hidden = kinds.iter().filter(|kind| **kind == b"Relu").count();
    let mut expected: Vec<&[u8]> = vec![b"Cast", b"Mul"];
    for _ in 0..hidden {
        expected.extend([&b"Gemm"[..], b"Relu"]);
    }
    expected.extend([&b"Gemm"[..], b"Slice", b"Cast", b"Where"]);
    if kinds != expected {
        return None;
    }
    let mut tensors: HashMap<&[u8], Message<'_>> = HashMap::new();
    for tensor in bytes(&graph, 5) {
        let tensor = message(tensor)?;
        tensors.insert(bytes(&tensor, 8).first().copied()?, tensor);
    }
    let floats = |name: &[u8]| -> Option<Vec<f32>> {
        let tensor = tensors.get(name)?;
        let raw = *bytes(tensor, 9).first()?;
        let known = numbers(tensor, 2) == [1] && raw.len() % 4 == 0;
        known.then(|| {
            raw.chunks_exact(4)
                .map(|four| f32::from_le_bytes([four[0], four[1], four[2], four[3]]))
                .collect()
        })
    };
    let [scale] = floats(bytes(&nodes[1], 1).get(1)?)?[..] else {
        return None;
    };
    let mut layers = Vec::new();
    for (node, _) in nodes
        .iter()
        .zip(&kinds)
        .filter(|(_, kind)| **kind == b"Gemm")
    {
        let [_, matrix, bias] = bytes(node, 1)[..] else {
            return None;
        };
        // The matrix goes output by output, and nothing else is done with it.
        let options = bytes(node, 5);
        let [option] = options[..] else { return None };
        let option = message(option)?;
        if bytes(&option, 1) != [b"transB"] || numbers(&option, 3) != [1] {
            return None;
        }
        let [outputs, inputs] = numbers(tensors.get(matrix)?, 1)[..] else {
            return None;
        };
        let (outputs, inputs) = (
            usize::try_from(outputs).ok()?,
            usize::try_from(inputs).ok()?,
        );
        let (by_output, bias) = (floats(matrix)?, floats(bias)?);
        if by_output.len() != outputs.checked_mul(inputs)? || bias.len() != outputs {
            return None;
        }
        let weights = (0..inputs)
            .flat_map(|input| by_output[input..].iter().step_by(inputs).copied())
            .collect();
        layers.push((outputs, weights, bias));
    }
    Some((scale, layers))
}
