//! How error messages quote text, matching `docs/flan/errors.md`
//! ("Quoting in messages").
//!
//! Based on `src/flan-js/text-syntax/export/MessageText.js` and
//! `IdentifierUtil.nameTextOf()` and `loneNameTextOf()` in
//! `src/flan-js/text-syntax/export/IdentifierUtil.js`.

use std::borrow::Borrow;
use std::fmt::Write as _;

use icu_properties::CodePointMapData;
use icu_properties::props::GeneralCategory;

use crate::flan_string::{FlanString, FlanStringAtom, decode_wtf8_next};
use crate::identifier::{is_identifier, is_reserved_word};

/// Returns `true` if `cp` is not a graphic character for message quoting:
/// Unicode general category `C` (`Cc`, `Cf`, `Cs`, `Co`, `Cn`), `Zl`, `Zp`,
/// or `Zs` other than ASCII space (`U+0020`).
pub fn is_non_graphic(cp: u32) -> bool {
    let Some(ch) = char::from_u32(cp) else {
        // Surrogates (`0xD800..=0xDFFF`) have general category `Cs`.
        return true;
    };
    if ch == ' ' {
        return false;
    }
    matches!(
        CodePointMapData::<GeneralCategory>::new().get(ch),
        GeneralCategory::Control
            | GeneralCategory::Format
            | GeneralCategory::Surrogate
            | GeneralCategory::PrivateUse
            | GeneralCategory::Unassigned
            | GeneralCategory::LineSeparator
            | GeneralCategory::ParagraphSeparator
            | GeneralCategory::SpaceSeparator
    )
}

/// Formats a UTF-8 string quoted as itself in an error message (a key,
/// keyword, tag, class name, or standalone name): compact single-line string
/// literal content without surrounding quotes (`\"`, `\\`, `\n`, `\r`, `\t`,
/// `\e`), with runs of other non-graphic code points in `\u{...}`.
pub fn content_of(text: &str) -> String {
    format_code_points(text.chars().map(|ch| ch as u32), true)
}

/// Like [`content_of`], for a [`FlanString`] (including unpaired surrogates).
pub fn content_of_string(text: &FlanString) -> String {
    format_code_points(text.code_points(), true)
}

/// Formats a list of strings quoted as themselves in backticks and joined as a
/// sentence with `last` before the final item (`MessageText.listOf`):
/// `` `a` `` for one, `` `a` and `b` `` for two, and `` `a`, `b`, and `c` ``
/// for three or more.
pub fn list_of<S: Borrow<FlanStringAtom>>(strings: &[S], last: &str) -> String {
    let texts: Vec<String> = strings
        .iter()
        .map(|s| content_of_string(s.borrow()))
        .collect();
    list_of_shown(&texts, last)
}

/// Formats a list as [`list_of`] does, of texts which are each as the message shows it already
/// (`MessageText.listOfShown`).
pub fn list_of_shown(texts: &[String], last: &str) -> String {
    match texts {
        [] => String::new(),
        [one] => format!("`{one}`"),
        [first, second] => format!("`{first}` {last} `{second}`"),
        [init @ .., end] => {
            let mut out = String::new();
            for text in init {
                let _ = write!(out, "`{text}`, ");
            }
            let _ = write!(out, "{last} `{end}`");
            out
        }
    }
}

/// Formats UTF-8 text already written in a syntax (a token, a character, a
/// path, a reference, or a phrase): graphic characters stay as written, and
/// runs of non-graphic code points are shown in `\u{...}`.
pub fn visible_of(text: &str) -> String {
    format_code_points(text.chars().map(|ch| ch as u32), false)
}

/// Like [`visible_of`], for a [`FlanString`] (including unpaired surrogates).
pub fn visible_of_string(text: &FlanString) -> String {
    format_code_points(text.code_points(), false)
}

/// Like [`visible_of`], for a well-formed WTF-8 byte slice (including unpaired
/// surrogates).
pub fn visible_of_wtf8_bytes(bytes: &[u8]) -> String {
    let mut pos = 0usize;
    let iter = std::iter::from_fn(move || {
        let (cp, next) = decode_wtf8_next(bytes, pos)?;
        pos = next;
        Some(cp)
    });
    format_code_points(iter, false)
}

/// Formats a member name as Flan writes it after `.` in an error message: bare
/// if it is an identifier, otherwise `"<content_of>"`.
#[cfg(test)]
pub(crate) fn name_text_of(name: &str) -> String {
    if is_identifier(name) {
        name.to_owned()
    } else {
        format!("\"{}\"", content_of(name))
    }
}

/// Formats a member name as Flan writes it after `.` in an error message: bare
/// if it is an identifier, otherwise `"<content_of_string>"`.
pub fn name_text_of_atom(name: &FlanStringAtom) -> String {
    if let Some(s) = name.as_ascii()
        && is_identifier(s)
    {
        return s.to_owned();
    }
    format!("\"{}\"", content_of_string(name))
}

/// Formats a name as an error message shows it where it stands by itself, and not after a `.`: as
/// [`name_text_of_atom`] does, but with a reserved word as a string literal too, as by itself it
/// would be read as the word (`IdentifierUtil.loneNameTextOf`).
pub fn lone_name_text_of_atom(name: &FlanStringAtom) -> String {
    match name.as_ascii() {
        Some(word) if is_reserved_word(word) => format!("\"{word}\""),
        _ => name_text_of_atom(name),
    }
}

/// Formats a list as [`list_of`] does, of names which [`lone_name_text_of_atom`] shows.
pub fn lone_name_list_of<S: Borrow<FlanStringAtom>>(names: &[S], last: &str) -> String {
    let texts: Vec<String> = names
        .iter()
        .map(|n| lone_name_text_of_atom(n.borrow()))
        .collect();
    list_of_shown(&texts, last)
}

fn named_escape(cp: u32) -> Option<&'static str> {
    match cp {
        0x22 => Some("\\\""),
        0x5c => Some("\\\\"),
        0x0a => Some("\\n"),
        0x0d => Some("\\r"),
        0x09 => Some("\\t"),
        0x1b => Some("\\e"),
        _ => None,
    }
}

fn format_code_points(cps: impl Iterator<Item = u32>, content_mode: bool) -> String {
    let mut out = String::new();
    let mut in_u_run = false;

    for cp in cps {
        if content_mode && let Some(esc) = named_escape(cp) {
            if in_u_run {
                out.push('}');
                in_u_run = false;
            }
            out.push_str(esc);
            continue;
        }
        if is_non_graphic(cp) {
            if in_u_run {
                out.push(',');
            } else {
                out.push_str("\\u{");
                in_u_run = true;
            }
            let _ = write!(out, "{cp:x}");
        } else {
            if in_u_run {
                out.push('}');
                in_u_run = false;
            }
            // Non-graphic check already caught surrogates and > 0x10FFFF.
            if let Some(ch) = char::from_u32(cp) {
                out.push(ch);
            }
        }
    }
    if in_u_run {
        out.push('}');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{
        content_of, content_of_string, lone_name_list_of, lone_name_text_of_atom, name_text_of,
        name_text_of_atom, visible_of, visible_of_string,
    };
    use crate::flan_string::{FlanStringAtom, FlanStringAtomBuf};

    fn atom_from_cps(cps: &[u32]) -> crate::flan_string::FlanStringAtom {
        let mut buf = FlanStringAtomBuf::new();
        for &cp in cps {
            buf.push_code_point(cp).unwrap();
        }
        buf.into_atom()
    }

    #[test]
    fn content_of_matches_message_text_rules() {
        let cases: &[(&str, &str)] = &[
            ("", ""),
            ("abc", "abc"),
            ("a b", "a b"),
            ("é😀", "é😀"),
            ("a\"b\\c", "a\\\"b\\\\c"),
            ("\n\r\t\x1b", "\\n\\r\\t\\e"),
            ("\x00\x01\x7f", "\\u{0,1,7f}"),
            ("\u{85}\u{9b}", "\\u{85,9b}"),
            ("\u{a0}\u{ad}", "\\u{a0,ad}"),
            ("\u{2028}\u{2029}", "\\u{2028,2029}"),
            ("\u{feff}\u{e000}", "\\u{feff,e000}"),
            ("\u{f0000}", "\\u{f0000}"),
            ("\u{3000}", "\\u{3000}"),
            ("\x00\t\x01", "\\u{0}\\t\\u{1}"),
            ("\x1b\u{9b}31m", "\\e\\u{9b}31m"),
        ];
        for &(input, expected) in cases {
            assert_eq!(content_of(input), expected, "input={input:?}");
        }

        // Unpaired surrogates via WTF-8.
        let s1 = atom_from_cps(&[0xd800, b'x' as u32]);
        assert_eq!(content_of_string(&s1), "\\u{d800}x");
        let s2 = atom_from_cps(&[b'x' as u32, 0xdc00]);
        assert_eq!(content_of_string(&s2), "x\\u{dc00}");
        let s3 = atom_from_cps(&[b'a' as u32, 0xd800, 0x09, 0x2028, b'"' as u32]);
        assert_eq!(content_of_string(&s3), "a\\u{d800}\\t\\u{2028}\\\"");
        let s4 = atom_from_cps(&[0x1b, 0x9b, 0x2028, 0xfeff, 0x09, 0xd800]);
        assert_eq!(content_of_string(&s4), "\\e\\u{9b,2028,feff}\\t\\u{d800}");
    }

    #[test]
    fn visible_of_matches_message_text_rules() {
        let cases: &[(&str, &str)] = &[
            ("", ""),
            ("\"a\\nb\"", "\"a\\nb\""),
            ("é😀 x", "é😀 x"),
            ("\t", "\\u{9}"),
            ("\x1b", "\\u{1b}"),
            ("\u{9b}", "\\u{9b}"),
            ("\"a\u{2028}\u{2029}b\"", "\"a\\u{2028,2029}b\""),
            ("\"\u{feff}\" \u{a0}", "\"\\u{feff}\" \\u{a0}"),
            ("\u{e0001}", "\\u{e0001}"),
        ];
        for &(input, expected) in cases {
            assert_eq!(visible_of(input), expected, "input={input:?}");
        }

        let s = atom_from_cps(&[0xd800]);
        assert_eq!(visible_of_string(&s), "\\u{d800}");
    }

    #[test]
    fn name_text_of_formats_identifiers_bare_and_others_quoted() {
        assert_eq!(name_text_of("map"), "map");
        assert_eq!(name_text_of("op +"), "\"op +\"");
        let weird = atom_from_cps(&[0x1b, 0x9b, 0x2028, 0xfeff, 0x09, 0xd800]);
        assert_eq!(
            name_text_of_atom(&weird),
            "\"\\e\\u{9b,2028,feff}\\t\\u{d800}\""
        );
    }

    #[test]
    fn lone_name_list_of_quotes_each_name_which_needs_it() {
        let names = ["a", "b c", "import"].map(FlanStringAtom::from);
        assert_eq!(lone_name_list_of(&names[..1], "and"), "`a`");
        assert_eq!(lone_name_list_of(&names[..2], "and"), "`a` and `\"b c\"`");
        assert_eq!(
            lone_name_list_of(&names, "or"),
            "`a`, `\"b c\"`, or `\"import\"`"
        );
    }

    #[test]
    fn lone_name_text_of_quotes_reserved_words() {
        for (name, expected) in [
            ("map", "map"),
            ("from", "from"),
            ("import", "\"import\""),
            ("op +", "\"op +\""),
        ] {
            assert_eq!(lone_name_text_of_atom(&name.into()), expected);
        }
    }
}
