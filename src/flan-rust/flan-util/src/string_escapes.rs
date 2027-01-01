//! Backslash escape cooking for Flan strings and template pieces, matching the
//! JS implementation's `StringEscapes.cook`.

use std::iter::Peekable;

use crate::{CodePoints, FlanString, FlanStringAtom, FlanStringAtomBuf};

/// Specific reason a backslash escape sequence failed to cook.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EscapeError {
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
        ch: FlanStringAtom,
    },
}

/// Cooks backslash escapes in a string per Flan's string syntax: `\\`, `\"`,
/// `\n`, `\t`, `\r`, `\e`, `\u{...}` (comma-separated hex code points up to
/// `10ffff`, surrogates allowed, optional ASCII spaces around commas), and `\`
/// followed by `\n` (line continuation, produces nothing).
///
/// Adjacent surrogates produced across escapes or literal text stay separate in
/// the resulting [`FlanStringAtom`].
pub fn cook_string_escapes(input: &FlanString) -> Result<FlanStringAtom, EscapeError> {
    let backslash = u32::from('\\');
    if !input.code_points().any(|cp| cp == backslash) {
        return Ok(input.clone().into());
    }

    let mut out = FlanStringAtomBuf::with_capacity(input.code_point_len());
    let mut rest = input.code_points().peekable();

    while let Some(cp) = rest.next() {
        if cp == backslash {
            cook_escape(&mut rest, &mut out)?;
        } else {
            out.push_code_point(cp)
                .expect("text holds valid code points");
        }
    }

    Ok(out.into_atom())
}

/// Convenience wrapper for valid UTF-8 slices.
pub fn cook_str_escapes(input: &str) -> Result<FlanStringAtom, EscapeError> {
    cook_string_escapes(&FlanStringAtom::from(input))
}

/// Cooks the escape of which `rest` has what follows the `\`.
fn cook_escape(
    rest: &mut Peekable<CodePoints<'_>>,
    out: &mut FlanStringAtomBuf,
) -> Result<(), EscapeError> {
    let cp = rest.next().ok_or(EscapeError::End)?;
    let cooked = match char::from_u32(cp) {
        Some(same @ ('\\' | '"')) => same,
        Some('n') => '\n',
        Some('t') => '\t',
        Some('r') => '\r',
        Some('e') => '\x1b',
        Some('\n') => return Ok(()),
        Some('u') => return cook_unicode_escape(rest, out),
        _ => {
            return Err(EscapeError::Escape {
                ch: FlanStringAtom::from_code_point(cp).expect("text holds valid code points"),
            });
        }
    };
    out.push_char(cooked);
    Ok(())
}

/// Cooks the escape of which `rest` has what follows the `\u`. The syntax of the
/// whole is checked before the range of any code point.
fn cook_unicode_escape(
    rest: &mut Peekable<CodePoints<'_>>,
    out: &mut FlanStringAtomBuf,
) -> Result<(), EscapeError> {
    let take = |rest: &mut Peekable<_>, c: char| rest.next_if_eq(&u32::from(c)).is_some();
    let is_hex = |cp: &u32| char::from_u32(*cp).is_some_and(|c| c.is_ascii_hexdigit());

    if !take(rest, '{') {
        return Err(EscapeError::Brace);
    }

    let mut hexes = Vec::new();
    loop {
        let mut hex = String::new();
        while let Some(digit) = rest.next_if(is_hex) {
            hex.extend(char::from_u32(digit));
        }
        if hex.is_empty() {
            return Err(EscapeError::Unicode);
        }
        hexes.push(hex);

        if take(rest, '}') {
            break;
        }
        while take(rest, ' ') {}
        if !take(rest, ',') {
            return Err(EscapeError::Unicode);
        }
        while take(rest, ' ') {}
    }

    for hex in hexes {
        let cp = u32::from_str_radix(&hex, 16).unwrap_or(u32::MAX);
        out.push_code_point(cp)
            .map_err(|_| EscapeError::Range { hex })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::{FlanStringAtom, FlanStringAtomBuf};

    use super::{EscapeError, cook_str_escapes, cook_string_escapes};

    #[test]
    fn cooks_standard_escapes_and_preserves_split_surrogates() {
        assert_eq!(
            cook_str_escapes(r#"a\nb\tc\rd\e\\\""#).unwrap(),
            FlanStringAtom::from("a\nb\tc\rd\x1b\\\"")
        );
        assert_eq!(
            cook_str_escapes("hello\\\nworld").unwrap(),
            FlanStringAtom::from("helloworld")
        );
        assert_eq!(
            cook_str_escapes(r"\u{41, 42 ,43}").unwrap(),
            FlanStringAtom::from("ABC")
        );
        assert_eq!(
            cook_str_escapes(r"\u{00000000000000000041}").unwrap(),
            FlanStringAtom::from("A")
        );
        // Adjacent surrogates across escapes stay separate code points.
        let split = cook_str_escapes(r"\u{d83d}\u{de00}").unwrap();
        assert_eq!(
            split.code_points().collect::<Vec<_>>(),
            vec![0xd83d, 0xde00]
        );
        assert_ne!(split, FlanStringAtom::from("\u{1f600}"));
        // Unpaired surrogate in input stays intact.
        let mut raw = FlanStringAtomBuf::new();
        raw.push_str("x");
        raw.push_code_point(0xd800).unwrap();
        raw.push_str(r"\n");
        let mut expected = FlanStringAtomBuf::new();
        expected.push_str("x");
        expected.push_code_point(0xd800).unwrap();
        expected.push_char('\n');
        assert_eq!(
            cook_string_escapes(&raw.into_atom()).unwrap(),
            expected.into_atom()
        );
    }

    #[test]
    fn reports_exact_escape_errors() {
        assert_eq!(cook_str_escapes(r"abc\"), Err(EscapeError::End));
        assert_eq!(cook_str_escapes(r"\u1234"), Err(EscapeError::Brace));
        assert_eq!(cook_str_escapes(r"\u{110000, }"), Err(EscapeError::Unicode));
        assert_eq!(
            cook_str_escapes(r"\u{110000}"),
            Err(EscapeError::Range {
                hex: "110000".into()
            })
        );
        assert_eq!(
            cook_str_escapes(r"\x"),
            Err(EscapeError::Escape {
                ch: FlanStringAtom::from("x")
            })
        );
    }
}
