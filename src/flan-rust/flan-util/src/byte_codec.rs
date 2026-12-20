//! Strict hexadecimal and unpadded base64url (RFC 4648 section 5) byte
//! encoding and decoding.

use std::fmt;

/// Lowercase hexadecimal alphabet.
const HEX_LOWER: &[u8; 16] = b"0123456789abcdef";

/// Base64url alphabet (RFC 4648 section 5).
const BASE64URL_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Sentinel for an invalid byte in decode lookup tables.
const INVALID: u8 = 0xff;

/// Reverse lookup table for ASCII hex digits (either case).
const HEX_DECODE: [u8; 128] = {
    let mut table = [INVALID; 128];
    let mut i = 0u8;
    while i < 10 {
        table[(b'0' + i) as usize] = i;
        i += 1;
    }
    let mut j = 0u8;
    while j < 6 {
        table[(b'a' + j) as usize] = 10 + j;
        table[(b'A' + j) as usize] = 10 + j;
        j += 1;
    }
    table
};

/// Reverse lookup table for ASCII base64url digits.
const BASE64URL_DECODE: [u8; 128] = {
    let mut table = [INVALID; 128];
    let mut i = 0usize;
    while i < 64 {
        table[BASE64URL_ALPHABET[i] as usize] = i as u8;
        i += 1;
    }
    table
};

/// Error returned when decoding hexadecimal text fails.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HexError {
    /// The input had an odd number of hex digits.
    OddLength,
    /// The input contained a character that is not an ASCII hex digit.
    BadCharacter(char),
}

impl fmt::Display for HexError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::OddLength => f.write_str("odd number of hex digits"),
            Self::BadCharacter(ch) => write!(f, "invalid hex digit: {ch:?}"),
        }
    }
}

impl std::error::Error for HexError {}

/// Error returned when decoding canonical unpadded base64url text fails.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Base64UrlError {
    /// The input length is 1 modulo 4, which cannot encode whole bytes.
    BadLength,
    /// The input contained a character outside `[A-Za-z0-9_-]`.
    BadCharacter(char),
    /// The final partial group carried non-zero leftover bits.
    NonCanonical,
}

impl fmt::Display for Base64UrlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadLength => f.write_str("invalid base64url length"),
            Self::BadCharacter(ch) => write!(f, "invalid base64url character: {ch:?}"),
            Self::NonCanonical => f.write_str("non-canonical base64url trailing bits"),
        }
    }
}

impl std::error::Error for Base64UrlError {}

/// Encodes `bytes` as lowercase hexadecimal digits, two per byte.
pub fn encode_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX_LOWER[(b >> 4) as usize] as char);
        out.push(HEX_LOWER[(b & 0x0f) as usize] as char);
    }
    out
}

/// Decodes hexadecimal digits (either case), two per byte.
///
/// Rejects any non-hex character or odd length.
pub fn decode_hex(text: &str) -> Result<Vec<u8>, HexError> {
    for ch in text.chars() {
        if !ch.is_ascii_hexdigit() {
            return Err(HexError::BadCharacter(ch));
        }
    }

    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return Err(HexError::OddLength);
    }

    let mut out = Vec::with_capacity(bytes.len() / 2);
    let (pairs, _) = bytes.as_chunks::<2>();
    for &[b0, b1] in pairs {
        let hi = HEX_DECODE[b0 as usize];
        let lo = HEX_DECODE[b1 as usize];
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

/// Encodes `bytes` as canonical unpadded base64url (RFC 4648 section 5).
pub fn encode_base64url(bytes: &[u8]) -> String {
    let out_len = (bytes.len() * 4).div_ceil(3);
    let mut out = String::with_capacity(out_len);

    let (chunks, remainder) = bytes.as_chunks::<3>();
    for &[b0, b1, b2] in chunks {
        let n = (u32::from(b0) << 16) | (u32::from(b1) << 8) | u32::from(b2);
        out.push(BASE64URL_ALPHABET[((n >> 18) & 0x3f) as usize] as char);
        out.push(BASE64URL_ALPHABET[((n >> 12) & 0x3f) as usize] as char);
        out.push(BASE64URL_ALPHABET[((n >> 6) & 0x3f) as usize] as char);
        out.push(BASE64URL_ALPHABET[(n & 0x3f) as usize] as char);
    }

    match remainder {
        [] => {}
        [b0] => {
            let n = u32::from(*b0);
            out.push(BASE64URL_ALPHABET[(n >> 2) as usize] as char);
            out.push(BASE64URL_ALPHABET[((n & 0x03) << 4) as usize] as char);
        }
        [b0, b1] => {
            let n = (u32::from(*b0) << 8) | u32::from(*b1);
            out.push(BASE64URL_ALPHABET[(n >> 10) as usize] as char);
            out.push(BASE64URL_ALPHABET[((n >> 4) & 0x3f) as usize] as char);
            out.push(BASE64URL_ALPHABET[((n & 0x0f) << 2) as usize] as char);
        }
        _ => unreachable!("as_chunks::<3>() remainder has length 0, 1, or 2"),
    }

    out
}

/// Decodes canonical unpadded base64url text (RFC 4648 section 5).
///
/// Checks length (`len % 4 == 1` -> [`Base64UrlError::BadLength`]), then
/// alphabet membership ([`Base64UrlError::BadCharacter`]), then canonical zero
/// leftover bits in a trailing 2- or 3-character group
/// ([`Base64UrlError::NonCanonical`]).
pub fn decode_base64url(text: &str) -> Result<Vec<u8>, Base64UrlError> {
    // Check length in UTF-8/ASCII terms after verifying length % 4 == 1 only
    // if ASCII, or check code points? In base64url, every valid char is ASCII,
    // and checking `chars().count() % 4 == 1` matches JS's `length % 4 === 1`
    // for ASCII and reports `BadCharacter` cleanly for non-ASCII.
    let mut values = Vec::with_capacity(text.len());
    let char_count = text.chars().count();
    if char_count % 4 == 1 {
        return Err(Base64UrlError::BadLength);
    }

    for ch in text.chars() {
        let code = ch as u32;
        if code >= 128 {
            return Err(Base64UrlError::BadCharacter(ch));
        }
        let v = BASE64URL_DECODE[code as usize];
        if v == INVALID {
            return Err(Base64UrlError::BadCharacter(ch));
        }
        values.push(v);
    }

    let mut out = Vec::with_capacity((values.len() * 3) / 4);
    let (chunks, remainder) = values.as_chunks::<4>();
    for &[v0, v1, v2, v3] in chunks {
        let n =
            (u32::from(v0) << 18) | (u32::from(v1) << 12) | (u32::from(v2) << 6) | u32::from(v3);
        out.push((n >> 16) as u8);
        out.push(((n >> 8) & 0xff) as u8);
        out.push((n & 0xff) as u8);
    }

    match remainder {
        [] => {}
        [v0, v1] => {
            if (v1 & 0x0f) != 0 {
                return Err(Base64UrlError::NonCanonical);
            }
            out.push((v0 << 2) | (v1 >> 4));
        }
        [v0, v1, v2] => {
            if (v2 & 0x03) != 0 {
                return Err(Base64UrlError::NonCanonical);
            }
            out.push((v0 << 2) | (v1 >> 4));
            out.push((v1 << 4) | (v2 >> 2));
        }
        _ => unreachable!("char_count % 4 != 1 was already checked"),
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{
        Base64UrlError, HexError, decode_base64url, decode_hex, encode_base64url, encode_hex,
    };

    #[test]
    fn hex_round_trips_and_errors() {
        assert_eq!(encode_hex(&[]), "");
        assert_eq!(encode_hex(&[0x00, 0x0a, 0xfe, 0xff]), "000afeff");
        assert_eq!(decode_hex(""), Ok(vec![]));
        assert_eq!(decode_hex("000AfEfF"), Ok(vec![0x00, 0x0a, 0xfe, 0xff]));
        assert_eq!(decode_hex("abc"), Err(HexError::OddLength));
        assert_eq!(decode_hex("0g"), Err(HexError::BadCharacter('g')));
        assert_eq!(decode_hex("0 "), Err(HexError::BadCharacter(' ')));
    }

    #[test]
    fn base64url_round_trips() {
        let cases: &[(&[u8], &str)] = &[
            (b"", ""),
            (b"f", "Zg"),
            (b"fo", "Zm8"),
            (b"foo", "Zm9v"),
            (b"foob", "Zm9vYg"),
            (b"fooba", "Zm9vYmE"),
            (b"foobar", "Zm9vYmFy"),
            (&[0xfb, 0xff, 0xfe], "-__-"),
        ];
        for &(bytes, encoded) in cases {
            assert_eq!(encode_base64url(bytes), encoded);
            assert_eq!(decode_base64url(encoded), Ok(bytes.to_vec()));
        }
    }

    #[test]
    fn base64url_rejects_bad_length_chars_and_non_canonical() {
        assert_eq!(decode_base64url("A"), Err(Base64UrlError::BadLength));
        assert_eq!(decode_base64url("AAAAA"), Err(Base64UrlError::BadLength));
        // Standard base64 characters and padding are rejected.
        assert_eq!(
            decode_base64url("Zg=="),
            Err(Base64UrlError::BadCharacter('='))
        );
        assert_eq!(
            decode_base64url("ab+c"),
            Err(Base64UrlError::BadCharacter('+'))
        );
        assert_eq!(
            decode_base64url("ab/c"),
            Err(Base64UrlError::BadCharacter('/'))
        );
        assert_eq!(
            decode_base64url("abé0"),
            Err(Base64UrlError::BadCharacter('é'))
        );
        // Non-zero trailing bits in 2-char and 3-char final groups.
        assert_eq!(decode_base64url("AB"), Err(Base64UrlError::NonCanonical));
        assert_eq!(decode_base64url("AAB"), Err(Base64UrlError::NonCanonical));
        // Canonical zero trailing bits succeed.
        assert_eq!(decode_base64url("AA"), Ok(vec![0]));
        assert_eq!(decode_base64url("AAA"), Ok(vec![0, 0]));
    }
}
