//! Backslash escape cooking for Flan strings and template pieces, matching the
//! JS reference's `StringEscapes.cook`.

use crate::{Wtf8Buf, Wtf8String};

/// Specific reason a backslash escape sequence failed to cook.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EscapeErrorKind {
    /// A backslash at the end of the text.
    End,
    /// `\u` not followed by `{`.
    Brace,
    /// Malformed `\u{...}` body or missing closing `}`.
    Unicode,
    /// A `\u{...}` code point greater than `U+10FFFF`.
    Range {
        /// Original hex text of the out-of-range code point.
        hex: String,
    },
    /// An unrecognized character after `\`.
    Escape {
        /// The single code point immediately following `\`.
        ch: Wtf8String,
    },
}

/// Error returned by [`cook_string_escapes`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscapeError {
    /// Byte offset of the offending `\` within the input WTF-8 buffer.
    pub at_byte: usize,
    /// Kind of escape error.
    pub kind: EscapeErrorKind,
}

/// Cooks backslash escapes in a WTF-8 string per Flan's string syntax:
/// `\\`, `\"`, `\n`, `\t`, `\r`, `\e`, `\u{...}` (comma-separated hex code
/// points up to `10ffff`, unpaired surrogates allowed, optional ASCII spaces
/// around commas), and `\` followed by `\n` (line continuation, produces
/// nothing).
///
/// Adjacent surrogates produced across escapes or literal text merge into
/// supplementary scalar values in the resulting [`Wtf8String`].
pub fn cook_string_escapes(input: &Wtf8String) -> Result<Wtf8String, EscapeError> {
    let bytes = input.as_bytes();
    if !bytes.contains(&b'\\') {
        return Ok(input.clone());
    }

    let mut out = Wtf8Buf::with_capacity(bytes.len());
    let mut i = 0usize;

    while i < bytes.len() {
        let Some(rel) = bytes[i..].iter().position(|&b| b == b'\\') else {
            push_raw_wtf8_slice(&mut out, &bytes[i..]);
            break;
        };
        let bs = i + rel;
        if bs > i {
            push_raw_wtf8_slice(&mut out, &bytes[i..bs]);
        }

        let Some(&next) = bytes.get(bs + 1) else {
            return Err(EscapeError {
                at_byte: bs,
                kind: EscapeErrorKind::End,
            });
        };

        match next {
            b'\\' => {
                out.push_char('\\');
                i = bs + 2;
            }
            b'"' => {
                out.push_char('"');
                i = bs + 2;
            }
            b'n' => {
                out.push_char('\n');
                i = bs + 2;
            }
            b't' => {
                out.push_char('\t');
                i = bs + 2;
            }
            b'r' => {
                out.push_char('\r');
                i = bs + 2;
            }
            b'e' => {
                out.push_char('\x1b');
                i = bs + 2;
            }
            b'\n' => {
                i = bs + 2;
            }
            b'u' => {
                i = cook_unicode_escape(bytes, bs, &mut out)?;
            }
            _ => {
                let (cp, _) = decode_wtf8_code_point_at(bytes, bs + 1);
                let mut ch_buf = Wtf8Buf::new();
                ch_buf
                    .push_code_point(cp)
                    .expect("input WTF-8 holds valid code points");
                return Err(EscapeError {
                    at_byte: bs,
                    kind: EscapeErrorKind::Escape {
                        ch: ch_buf.into_string(),
                    },
                });
            }
        }
    }

    Ok(out.into_string())
}

/// Convenience wrapper for valid UTF-8 slices.
pub fn cook_str_escapes(input: &str) -> Result<Wtf8String, EscapeError> {
    cook_string_escapes(&Wtf8String::from(input))
}

fn cook_unicode_escape(bytes: &[u8], bs: usize, out: &mut Wtf8Buf) -> Result<usize, EscapeError> {
    if bytes.get(bs + 2) != Some(&b'{') {
        return Err(EscapeError {
            at_byte: bs,
            kind: EscapeErrorKind::Brace,
        });
    }

    // Match `/([0-9a-fA-F]+(?: *, *[0-9a-fA-F]+)*)\}/y` at `bs + 3`.
    // Syntax of the whole escape is validated before checking code point range.
    let mut cur = bs + 3;
    let mut hex_ranges: Vec<(usize, usize)> = Vec::new();

    loop {
        let hex_start = cur;
        while cur < bytes.len() && bytes[cur].is_ascii_hexdigit() {
            cur += 1;
        }
        if cur == hex_start {
            return Err(EscapeError {
                at_byte: bs,
                kind: EscapeErrorKind::Unicode,
            });
        }
        hex_ranges.push((hex_start, cur));

        if bytes.get(cur) == Some(&b'}') {
            cur += 1;
            break;
        }

        // Expect ` *, *` followed by another hex run.
        let mut sep = cur;
        while bytes.get(sep) == Some(&b' ') {
            sep += 1;
        }
        if bytes.get(sep) != Some(&b',') {
            return Err(EscapeError {
                at_byte: bs,
                kind: EscapeErrorKind::Unicode,
            });
        }
        sep += 1;
        while bytes.get(sep) == Some(&b' ') {
            sep += 1;
        }
        cur = sep;
    }

    for (start, end) in hex_ranges {
        let hex_bytes = &bytes[start..end];
        let mut val: u32 = 0;
        let mut overflow = false;
        for &b in hex_bytes {
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u32,
                b'a'..=b'f' => (b - b'a' + 10) as u32,
                b'A'..=b'F' => (b - b'A' + 10) as u32,
                _ => unreachable!(),
            };
            val = val.saturating_mul(16).saturating_add(d);
            if val > 0x10_ffff {
                overflow = true;
            }
        }
        if overflow || val > 0x10_ffff {
            let hex = std::str::from_utf8(hex_bytes)
                .expect("hex digits are ASCII")
                .to_string();
            return Err(EscapeError {
                at_byte: bs,
                kind: EscapeErrorKind::Range { hex },
            });
        }
        out.push_code_point(val).expect("validated <= 0x10FFFF");
    }

    Ok(cur)
}

/// Appends a well-formed WTF-8 byte slice to `out`, preserving surrogate-pair
/// merging across boundaries (e.g. a trailing high surrogate in `out` followed
/// by a leading low surrogate in `slice`).
fn push_raw_wtf8_slice(out: &mut Wtf8Buf, slice: &[u8]) {
    let mut i = 0usize;
    while i < slice.len() {
        let (cp, len) = decode_wtf8_code_point_at(slice, i);
        out.push_code_point(cp)
            .expect("input WTF-8 holds valid code points");
        i += len;
    }
}

fn decode_wtf8_code_point_at(bytes: &[u8], pos: usize) -> (u32, usize) {
    let b0 = bytes[pos];
    if b0 < 0x80 {
        (b0 as u32, 1)
    } else if b0 < 0xe0 {
        let b1 = bytes[pos + 1];
        ((((b0 & 0x1f) as u32) << 6) | ((b1 & 0x3f) as u32), 2)
    } else if b0 < 0xf0 {
        let b1 = bytes[pos + 1];
        let b2 = bytes[pos + 2];
        (
            (((b0 & 0x0f) as u32) << 12) | (((b1 & 0x3f) as u32) << 6) | ((b2 & 0x3f) as u32),
            3,
        )
    } else {
        let b1 = bytes[pos + 1];
        let b2 = bytes[pos + 2];
        let b3 = bytes[pos + 3];
        (
            (((b0 & 0x07) as u32) << 18)
                | (((b1 & 0x3f) as u32) << 12)
                | (((b2 & 0x3f) as u32) << 6)
                | ((b3 & 0x3f) as u32),
            4,
        )
    }
}

#[cfg(test)]
mod tests {
    use crate::{Wtf8Buf, Wtf8String};

    use super::{EscapeError, EscapeErrorKind, cook_str_escapes, cook_string_escapes};

    #[test]
    fn cooks_standard_escapes_and_merges_surrogates() {
        assert_eq!(
            cook_str_escapes(r#"a\nb\tc\rd\e\\\""#).unwrap(),
            Wtf8String::from("a\nb\tc\rd\x1b\\\"")
        );
        assert_eq!(
            cook_str_escapes("hello\\\nworld").unwrap(),
            Wtf8String::from("helloworld")
        );
        assert_eq!(
            cook_str_escapes(r"\u{41, 42 ,43}").unwrap(),
            Wtf8String::from("ABC")
        );
        assert_eq!(
            cook_str_escapes(r"\u{00000000000000000041}").unwrap(),
            Wtf8String::from("A")
        );
        // Paired surrogates across escapes merge into U+1F600.
        assert_eq!(
            cook_str_escapes(r"\u{d83d}\u{de00}").unwrap(),
            Wtf8String::from("\u{1f600}")
        );
        // Unpaired surrogate in input stays intact when no matching partner.
        let mut raw = Wtf8Buf::new();
        raw.push_str("x");
        raw.push_code_point(0xd800).unwrap();
        raw.push_str(r"\n");
        let mut expected = Wtf8Buf::new();
        expected.push_str("x");
        expected.push_code_point(0xd800).unwrap();
        expected.push_char('\n');
        assert_eq!(
            cook_string_escapes(&raw.into_string()).unwrap(),
            expected.into_string()
        );
    }

    #[test]
    fn reports_exact_escape_errors() {
        assert_eq!(
            cook_str_escapes(r"abc\"),
            Err(EscapeError {
                at_byte: 3,
                kind: EscapeErrorKind::End
            })
        );
        assert_eq!(
            cook_str_escapes(r"\u1234"),
            Err(EscapeError {
                at_byte: 0,
                kind: EscapeErrorKind::Brace
            })
        );
        assert_eq!(
            cook_str_escapes(r"\u{110000, }"),
            Err(EscapeError {
                at_byte: 0,
                kind: EscapeErrorKind::Unicode
            })
        );
        assert_eq!(
            cook_str_escapes(r"\u{110000}"),
            Err(EscapeError {
                at_byte: 0,
                kind: EscapeErrorKind::Range {
                    hex: "110000".into()
                }
            })
        );
        assert_eq!(
            cook_str_escapes(r"\x"),
            Err(EscapeError {
                at_byte: 0,
                kind: EscapeErrorKind::Escape {
                    ch: Wtf8String::from("x")
                }
            })
        );
    }
}
