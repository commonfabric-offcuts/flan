//! Canonical hashing of Flan values under `fid1`, `flan`, and `sha256`.
//!
//! Implements the `fid1` byte stream specified in `docs/formats/hashing.md`
//! (and `archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md`)
//! as well as the `flan:`-prefixed stream with identity tags for `flan`, and
//! raw SHA-256 of `blob` bytes for `sha256`. Every container traversal is
//! iterative on an explicit heap stack so nesting depth is bounded only by
//! memory.

use std::collections::btree_map;

use flan_util::{FlanString, FlanStringAtom};
use num_bigint::BigInt;

use crate::array::{ArrayItem, ArrayItems};
use crate::blob::FabricBlob;
use crate::problem::{Problem, RuntimeError};
use crate::record::FabricRecord;
use crate::sha256::Sha256;
use crate::value::{QuantNumber, Value};

/// ASCII prefix `flan:` fed before the value stream for the `flan` algorithm.
pub const FLAN_HASH_PREFIX: &[u8] = b"flan:";

/// Maximum UTF-8 (WTF-8) byte length of a string encoded directly in the
/// `fid1` byte stream; longer strings use `tags::STRING_HASH` and their
/// SHA-256 digest.
pub const DIRECT_STRING_MAX: usize = 64;

/// Tag bytes of the `fid1` and `flan` hash byte streams.
pub mod tags {
    /// End of an `array` or `record`.
    pub const END: u8 = 0x00;
    /// Maximal run of holes in an `array`, followed by unsigned LEB128 count.
    pub const HOLE: u8 = 0x01;
    /// Opening tag of an `array`.
    pub const ARRAY: u8 = 0x10;
    /// Opening tag of a `record`.
    pub const RECORD: u8 = 0x11;
    /// Opening tag of a `pickle` (tag string + payload value).
    pub const PICKLE: u8 = 0x12;
    /// Opening tag of a `message` (name string + args array + keywords record).
    pub const MESSAGE: u8 = 0x13;
    /// `null`.
    pub const NULL: u8 = 0x20;
    /// `undefined`.
    pub const UNDEFINED: u8 = 0x21;
    /// `boolean`, followed by `0x00` (`false`) or `0x01` (`true`).
    pub const BOOLEAN: u8 = 0x22;
    /// `float`, followed by 8 big-endian IEEE 754 binary64 bytes (canonical NaN).
    pub const FLOAT: u8 = 0x23;
    /// Direct `string` (`<= 64` WTF-8 bytes): length byte + WTF-8 bytes.
    pub const STRING: u8 = 0x24;
    /// `blob`: unsigned LEB128 length + raw bytes.
    pub const BLOB: u8 = 0x25;
    /// `int`: unsigned LEB128 byte length + minimal two's-complement bytes.
    pub const INT: u8 = 0x26;
    /// Standard quant unit `epochNsec` with an `int` value.
    pub const EPOCH_NSEC: u8 = 0x27;
    /// Standard quant unit `epochDay` with an `int` value.
    pub const EPOCH_DAY: u8 = 0x28;
    /// `hash`: tag string + unsigned LEB128 payload length + payload bytes.
    pub const HASH: u8 = 0x29;
    /// `symbol`: name encoded as a complete `string`.
    pub const SYMBOL: u8 = 0x2a;
    /// Standard quant unit `durationNsec` with an `int` value.
    pub const DURATION_NSEC: u8 = 0x2e;
    /// Standard quant unit `durationDay` with an `int` value.
    pub const DURATION_DAY: u8 = 0x2f;
    /// Non-standard `quant` (or standard unit with `float` value).
    pub const QUANT: u8 = 0x30;
    /// `flan`-only `iota`: unsigned LEB128 length + minimal two's-complement sequence.
    pub const IOTA: u8 = 0x80;
    /// `flan`-only `object`: followed by its `iota` encoding (`0x80 ...`).
    pub const OBJECT: u8 = 0x81;
    /// `char`: unsigned LEB128 byte length + minimal two's-complement code point. Like the two
    /// before it, it's a value of this project's own, which the format leaves unassigned.
    pub const CHAR: u8 = 0x82;
    /// Hashed `string` (`> 64` WTF-8 bytes): 32-byte SHA-256 digest of WTF-8 bytes.
    pub const STRING_HASH: u8 = 0xf0;
}

/// Returns the `fid1` stream tag byte for a standard `quant` unit when paired
/// with an `int` value, or `None` for any other unit.
pub fn standard_quant_hash_tag(unit: &str) -> Option<u8> {
    match unit {
        "epochNsec" => Some(tags::EPOCH_NSEC),
        "epochDay" => Some(tags::EPOCH_DAY),
        "durationNsec" => Some(tags::DURATION_NSEC),
        "durationDay" => Some(tags::DURATION_DAY),
        _ => None,
    }
}

/// Destination receiving chunks of a `fid1` / `flan` hash byte stream.
pub trait ByteTarget {
    /// Final result produced when the stream finishes.
    type Output;

    /// Appends a slice of bytes to this target.
    fn write_chunk(&mut self, bytes: &[u8]);

    /// Finishes the stream and returns its output.
    fn finish(self) -> Self::Output;
}

impl ByteTarget for Sha256 {
    type Output = [u8; 32];

    #[inline]
    fn write_chunk(&mut self, bytes: &[u8]) {
        self.update(bytes);
    }

    #[inline]
    fn finish(self) -> [u8; 32] {
        self.finalize()
    }
}

impl ByteTarget for Vec<u8> {
    type Output = Vec<u8>;

    #[inline]
    fn write_chunk(&mut self, bytes: &[u8]) {
        self.extend_from_slice(bytes);
    }

    #[inline]
    fn finish(self) -> Vec<u8> {
        self
    }
}

/// Buffered writer for the `fid1` / `flan` hash byte stream.
///
/// Mirrors JS `ByteSink`: small primitives accumulate in a 4 KiB buffer before
/// flushing to `target`, while large slices (`blob`s, huge `int`s) flush the
/// buffer and stream directly without copying.
pub struct Fid1Writer<T: ByteTarget> {
    buf: [u8; 4096],
    at: usize,
    target: T,
}

impl<T: ByteTarget> Fid1Writer<T> {
    /// Creates a new writer backed by `target`.
    pub fn new(target: T) -> Self {
        Self {
            buf: [0u8; 4096],
            at: 0,
            target,
        }
    }

    /// Flushes any buffered bytes to the target.
    #[inline]
    fn flush(&mut self) {
        if self.at > 0 {
            self.target.write_chunk(&self.buf[..self.at]);
            self.at = 0;
        }
    }

    /// Finishes the stream, flushing buffered bytes and returning the target's
    /// final output.
    pub fn finish(mut self) -> T::Output {
        self.flush();
        self.target.finish()
    }

    /// Appends a single byte.
    #[inline]
    pub fn write_byte(&mut self, b: u8) {
        if self.at == self.buf.len() {
            self.flush();
        }
        self.buf[self.at] = b;
        self.at += 1;
    }

    /// Appends a slice of bytes.
    #[inline]
    pub fn write_bytes(&mut self, bytes: &[u8]) {
        if bytes.len() <= self.buf.len() - self.at {
            self.buf[self.at..self.at + bytes.len()].copy_from_slice(bytes);
            self.at += bytes.len();
        } else {
            self.flush();
            self.target.write_chunk(bytes);
        }
    }

    /// Appends a non-negative integer as unsigned LEB128 (DWARF v5 Section 7.6).
    #[inline]
    pub fn write_leb128(&mut self, mut n: u64) {
        if self.at > self.buf.len() - 10 {
            self.flush();
        }
        loop {
            let low = (n & 0x7f) as u8;
            n >>= 7;
            if n == 0 {
                self.buf[self.at] = low;
                self.at += 1;
                break;
            }
            self.buf[self.at] = low | 0x80;
            self.at += 1;
        }
    }

    /// Appends an IEEE 754 binary64 float in big-endian byte order, mapping
    /// every NaN bit pattern to canonical quiet NaN `0x7ff8_0000_0000_0000`.
    #[inline]
    pub fn write_float64(&mut self, n: f64) {
        let bits = if n.is_nan() {
            0x7ff8_0000_0000_0000u64
        } else {
            n.to_bits()
        };
        self.write_bytes(&bits.to_be_bytes());
    }

    /// Appends a complete tagged `string` encoding (direct when `<= 64` WTF-8
    /// bytes, otherwise `tags::STRING_HASH` + SHA-256 of the WTF-8 bytes).
    #[inline]
    pub fn write_flan_string(&mut self, text: &FlanString) {
        let len = text.utf8_len();
        if len <= DIRECT_STRING_MAX {
            self.write_byte(tags::STRING);
            self.write_byte(len as u8);
            for piece in text.utf8_pieces() {
                self.write_bytes(&piece);
            }
        } else {
            self.write_byte(tags::STRING_HASH);
            let mut hasher = Sha256::new();
            for piece in text.utf8_pieces() {
                hasher.update(&piece);
            }
            self.write_bytes(&hasher.finalize());
        }
    }

    /// Appends a tagged `i64` in minimal big-endian two's-complement form
    /// without heap allocation.
    #[inline]
    pub fn write_tagged_i64(&mut self, tag: u8, n: i64) {
        let be = n.to_be_bytes();
        let skip = if n < 0 { 0xffu8 } else { 0x00u8 };
        let mut at = 0;
        while at < 7 && be[at] == skip && (be[at + 1] & 0x80) == (skip & 0x80) {
            at += 1;
        }
        let slice = &be[at..];
        self.write_byte(tag);
        self.write_byte(slice.len() as u8);
        self.write_bytes(slice);
    }

    /// Appends a tagged `BigInt` in minimal big-endian two's-complement form.
    #[inline]
    pub fn write_tagged_bigint(&mut self, tag: u8, n: &BigInt) {
        if let Ok(small) = i64::try_from(n) {
            self.write_tagged_i64(tag, small);
            return;
        }
        let bytes = n.to_signed_bytes_be();
        self.write_byte(tag);
        self.write_leb128(bytes.len() as u64);
        self.write_bytes(&bytes);
    }

    /// Appends a complete tagged `blob`.
    #[inline]
    pub fn write_blob(&mut self, blob: &FabricBlob) {
        self.write_byte(tags::BLOB);
        self.write_leb128(blob.len() as u64);
        for piece in blob.pieces() {
            self.write_bytes(piece);
        }
    }

    /// Appends a complete tagged `hash`.
    #[inline]
    pub fn write_hash(&mut self, tag: &FlanStringAtom, payload: &[u8]) {
        self.write_byte(tags::HASH);
        self.write_flan_string(tag);
        self.write_leb128(payload.len() as u64);
        self.write_bytes(payload);
    }

    /// Appends a complete tagged `symbol`.
    #[inline]
    pub fn write_symbol(&mut self, sym: &FlanStringAtom) {
        self.write_byte(tags::SYMBOL);
        self.write_flan_string(sym);
    }

    /// Appends a complete tagged `quant` (standard temporal `int` form or
    /// generic `tags::QUANT` unit-and-number form).
    #[inline]
    pub fn write_quant(&mut self, unit: &FlanStringAtom, value: &QuantNumber) {
        if let Some(unit_str) = unit.as_ascii()
            && let Some(tag) = standard_quant_hash_tag(unit_str)
            && let QuantNumber::Int(n) = value
        {
            self.write_tagged_bigint(tag, n.as_bigint());
            return;
        }
        self.write_byte(tags::QUANT);
        self.write_flan_string(unit);
        match value {
            QuantNumber::Int(n) => self.write_tagged_bigint(tags::INT, n.as_bigint()),
            QuantNumber::Float(f) => {
                self.write_byte(tags::FLOAT);
                self.write_float64(*f);
            }
        }
    }

    /// Appends a `flan`-algorithm `iota` encoding (`0x80 || len || seq`).
    #[inline]
    pub fn write_iota(&mut self, seq: i64) {
        self.write_tagged_i64(tags::IOTA, seq);
    }

    /// Appends a `flan`-algorithm `object` encoding (`0x81 || 0x80 || len || seq`).
    #[inline]
    pub fn write_object(&mut self, seq: i64) {
        self.write_byte(tags::OBJECT);
        self.write_tagged_i64(tags::IOTA, seq);
    }

    fn write_string_for(
        &mut self,
        text: &FlanString,
        reject_split_pairs: bool,
    ) -> Result<(), RuntimeError> {
        if reject_split_pairs && text.has_split_surrogate_pair() {
            return Err(
                RuntimeError::try_new(Problem::SplitSurrogatePairNotHashable {
                    algorithm: FlanStringAtom::from("fid1"),
                })
                .expect("valid SplitSurrogatePairNotHashable problem"),
            );
        }
        self.write_flan_string(text);
        Ok(())
    }

    /// Encodes a pure data [`Value`] iteratively into this writer.
    ///
    /// When `reject_split_pairs` is `true` (for `fid1`), any string or name
    /// containing a split surrogate pair returns
    /// [`Problem::SplitSurrogatePairNotHashable`].
    pub fn encode_value(
        &mut self,
        root: &Value,
        reject_split_pairs: bool,
    ) -> Result<(), RuntimeError> {
        enum Frame<'a> {
            Array(ArrayItems<'a>),
            Record(btree_map::Iter<'a, FlanStringAtom, Value>),
            MessageKeywords(&'a FabricRecord),
        }

        let mut stack: Vec<Frame<'_>> = Vec::new();
        let mut next: Option<&Value> = Some(root);

        loop {
            if let Some(val) = next.take() {
                match val {
                    Value::Null => self.write_byte(tags::NULL),
                    Value::Undefined => self.write_byte(tags::UNDEFINED),
                    Value::Boolean(b) => {
                        self.write_byte(tags::BOOLEAN);
                        self.write_byte(u8::from(*b));
                    }
                    Value::Char(c) => {
                        self.write_tagged_i64(tags::CHAR, i64::from(c.code_point()));
                    }
                    Value::Int(n) => self.write_tagged_bigint(tags::INT, n.as_bigint()),
                    Value::Float(f) => {
                        self.write_byte(tags::FLOAT);
                        self.write_float64(*f);
                    }
                    Value::String(s) => self.write_string_for(s, reject_split_pairs)?,
                    Value::Symbol(s) => {
                        self.write_byte(tags::SYMBOL);
                        self.write_string_for(s.as_atom(), reject_split_pairs)?;
                    }
                    Value::Blob(bytes) => self.write_blob(bytes),
                    Value::Hash { tag, payload } => {
                        self.write_byte(tags::HASH);
                        self.write_string_for(tag.as_atom(), reject_split_pairs)?;
                        self.write_leb128(payload.len() as u64);
                        self.write_bytes(payload);
                    }
                    Value::Quant { unit, value } => {
                        if let Some(unit_str) = unit.as_atom().as_ascii()
                            && let Some(tag) = standard_quant_hash_tag(unit_str)
                            && let QuantNumber::Int(n) = value
                        {
                            self.write_tagged_bigint(tag, n.as_bigint());
                        } else {
                            self.write_byte(tags::QUANT);
                            self.write_string_for(unit.as_atom(), reject_split_pairs)?;
                            match value {
                                QuantNumber::Int(n) => {
                                    self.write_tagged_bigint(tags::INT, n.as_bigint());
                                }
                                QuantNumber::Float(f) => {
                                    self.write_byte(tags::FLOAT);
                                    self.write_float64(*f);
                                }
                            }
                        }
                    }
                    Value::Array(arr) => {
                        self.write_byte(tags::ARRAY);
                        stack.push(Frame::Array(arr.items()));
                    }
                    Value::Record(rec) => {
                        self.write_byte(tags::RECORD);
                        stack.push(Frame::Record(rec.iter()));
                    }
                    Value::Pickle(p) => {
                        self.write_byte(tags::PICKLE);
                        self.write_string_for(p.tag(), reject_split_pairs)?;
                        next = Some(p.payload());
                    }
                    Value::Message(m) => {
                        self.write_byte(tags::MESSAGE);
                        self.write_string_for(m.name(), reject_split_pairs)?;
                        stack.push(Frame::MessageKeywords(m.keywords()));
                        self.write_byte(tags::ARRAY);
                        stack.push(Frame::Array(m.args().items()));
                    }
                }
                continue;
            }

            let Some(top) = stack.last_mut() else {
                return Ok(());
            };

            match top {
                Frame::MessageKeywords(rec) => {
                    let rec = *rec;
                    stack.pop();
                    self.write_byte(tags::RECORD);
                    stack.push(Frame::Record(rec.iter()));
                }
                Frame::Array(items) => {
                    let mut pushed = false;
                    for item in items.by_ref() {
                        match item {
                            ArrayItem::Holes { count, .. } => {
                                self.write_byte(tags::HOLE);
                                self.write_leb128(count as u64);
                            }
                            ArrayItem::Value { value, .. } => {
                                next = Some(value);
                                pushed = true;
                                break;
                            }
                        }
                    }
                    if !pushed {
                        self.write_byte(tags::END);
                        stack.pop();
                    }
                }
                Frame::Record(iter) => {
                    if let Some((key, value)) = iter.next() {
                        self.write_string_for(key, reject_split_pairs)?;
                        next = Some(value);
                    } else {
                        self.write_byte(tags::END);
                        stack.pop();
                    }
                }
            }
        }
    }
}

/// Computes the 32-byte `fid1` SHA-256 digest of a pure data [`Value`].
pub fn fid1_digest(value: &Value) -> Result<[u8; 32], RuntimeError> {
    let mut writer = Fid1Writer::new(Sha256::new());
    writer.encode_value(value, true)?;
    Ok(writer.finish())
}

/// Produces the raw `fid1` hash byte stream of a pure data [`Value`].
pub fn fid1_stream(value: &Value) -> Result<Vec<u8>, RuntimeError> {
    let mut writer = Fid1Writer::new(Vec::new());
    writer.encode_value(value, true)?;
    Ok(writer.finish())
}

/// Computes the 32-byte `flan` SHA-256 digest of a pure data [`Value`].
pub fn flan_digest(value: &Value) -> [u8; 32] {
    let mut writer = Fid1Writer::new(Sha256::new());
    writer.write_bytes(FLAN_HASH_PREFIX);
    writer
        .encode_value(value, false)
        .expect("flan hash accepts every pure data value");
    writer.finish()
}

/// Produces the raw `flan` hash byte stream (`flan:` + value stream) of a pure
/// data [`Value`].
pub fn flan_stream(value: &Value) -> Vec<u8> {
    let mut writer = Fid1Writer::new(Vec::new());
    writer.write_bytes(FLAN_HASH_PREFIX);
    writer
        .encode_value(value, false)
        .expect("flan hash accepts every pure data value");
    writer.finish()
}

/// Hashes a pure data [`Value`] under the named algorithm (`fid1`, `flan`, or
/// `sha256`), returning a `Value::Hash` or a catalog [`RuntimeError`].
pub fn hash_value(value: &Value, algorithm: &FlanStringAtom) -> Result<Value, RuntimeError> {
    match algorithm.as_ascii() {
        Some("fid1") => {
            let digest = fid1_digest(value)?;
            Value::hash("fid1", digest.as_slice())
        }
        Some("flan") => {
            let digest = flan_digest(value);
            Value::hash("flan", digest.as_slice())
        }
        Some("sha256") => match value {
            Value::Blob(bytes) => {
                let digest = Sha256::digest(&bytes.to_bytes());
                Value::hash("sha256", digest.as_slice())
            }
            _ => Err(RuntimeError::try_new(Problem::NotHashable {
                class_name: FlanStringAtom::from(value.value_type().class_name()),
                algorithm: FlanStringAtom::from("sha256"),
            })
            .expect("valid NotHashable problem")),
        },
        _ => Err(RuntimeError::try_new(Problem::HashAlgorithmUnknown {
            algorithm: algorithm.clone(),
        })
        .expect("valid HashAlgorithmUnknown problem")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::FabricArray;
    use flan_util::FlanStringAtomBuf;

    fn to_hex(bytes: &[u8]) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(bytes.len() * 2);
        for &b in bytes {
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
        out
    }

    #[test]
    fn hashes_the_whole_of_long_text_which_is_not_ascii() {
        let text = "\u{6f22}".repeat(9000);
        let expected = [&[tags::STRING_HASH][..], &Sha256::digest(text.as_bytes())].concat();
        assert_eq!(
            fid1_stream(&Value::string(text.as_str())).unwrap(),
            expected
        );
    }

    #[test]
    fn encodes_primitives_and_boundaries_matching_spec() {
        assert_eq!(to_hex(&fid1_stream(&Value::Null).unwrap()), "20");
        assert_eq!(to_hex(&fid1_stream(&Value::Boolean(true)).unwrap()), "2201");
        assert_eq!(
            to_hex(&fid1_stream(&Value::Boolean(false)).unwrap()),
            "2200"
        );
        assert_eq!(to_hex(&fid1_stream(&Value::Undefined).unwrap()), "21");

        // Int boundaries in minimal two's complement.
        assert_eq!(to_hex(&fid1_stream(&Value::int(0)).unwrap()), "260100");
        assert_eq!(to_hex(&fid1_stream(&Value::int(127)).unwrap()), "26017f");
        assert_eq!(to_hex(&fid1_stream(&Value::int(128)).unwrap()), "26020080");
        assert_eq!(to_hex(&fid1_stream(&Value::int(-1)).unwrap()), "2601ff");
        assert_eq!(to_hex(&fid1_stream(&Value::int(-128)).unwrap()), "260180");
        assert_eq!(to_hex(&fid1_stream(&Value::int(-129)).unwrap()), "2602ff7f");

        // A `char` by its number, under a tag byte of its own.
        for (cp, hex) in [
            (0, "820100"),
            (0x61, "820161"),
            (0xd800, "820300d800"),
            (0x1f389, "820301f389"),
        ] {
            let c = Value::Char(crate::FabricChar::new(cp).unwrap());
            assert_eq!(to_hex(&fid1_stream(&c).unwrap()), hex);
        }

        // Float NaN canonicalization and signed zero.
        let weird_nan = f64::from_bits(0xfff8_0000_0000_1234);
        assert_eq!(
            to_hex(&fid1_stream(&Value::Float(weird_nan)).unwrap()),
            "237ff8000000000000"
        );
        assert_eq!(
            to_hex(&fid1_stream(&Value::Float(-0.0)).unwrap()),
            "238000000000000000"
        );
        assert_eq!(
            to_hex(&fid1_stream(&Value::Float(0.0)).unwrap()),
            "230000000000000000"
        );

        // String 64-byte direct vs 65-byte hashed boundary and lone surrogate.
        assert_eq!(
            to_hex(&fid1_stream(&Value::string("a".repeat(64))).unwrap()),
            format!("2440{}", "61".repeat(64))
        );
        assert_eq!(
            to_hex(&fid1_stream(&Value::string("a".repeat(65))).unwrap()),
            "f0635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0"
        );
        let mut lone = FlanStringAtomBuf::new();
        lone.push_code_point(0xd800).unwrap();
        assert_eq!(
            to_hex(&fid1_stream(&Value::string(lone.into_atom())).unwrap()),
            "2403eda080"
        );

        // Split surrogate pair is refused by `fid1`, accepted as 6 bytes by `flan`.
        let split = FlanStringAtom::from_code_points([0xd83d, 0xde00]).unwrap();
        let split_val = Value::string(split);
        let err = fid1_digest(&split_val).unwrap_err();
        assert_eq!(
            err.problem().tag().as_ascii(),
            Some("core.problem.SplitSurrogatePairNotHashable@1")
        );
        assert_eq!(
            to_hex(&flan_stream(&split_val)),
            "666c616e3a2406eda0bdedb880"
        );
    }

    #[test]
    fn hashes_100k_deep_nested_arrays_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .name("deep-hash".into())
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut v = Value::int(1);
                for _ in 0..100_000 {
                    v = Value::Array(FabricArray::from_values(vec![v]).unwrap());
                }
                let d1 = fid1_digest(&v).unwrap();
                let d2 = flan_digest(&v);
                assert_ne!(d1, d2);
                // Verify stream matches direct digest for deep nesting.
                let mut h = Sha256::new();
                h.update(&vec![tags::ARRAY; 100_000]);
                h.update(&[tags::INT, 0x01, 0x01]);
                h.update(&vec![tags::END; 100_000]);
                assert_eq!(d1, h.finalize());
            })
            .expect("spawn thread");
        handle.join().expect("deep hash thread panicked");
    }
}
