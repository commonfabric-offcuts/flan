//! Terminal display width of text by grapheme cluster, skipping standard
//! terminal escape sequences.
//!
//! Matches the rules of the project's `@this/text-width` package:
//!
//! * Printable ASCII (`0x20..=0x7e`) takes 1 column per byte without
//!   segmentation.
//! * Standard terminal escape sequences (CSI, OSC, DCS, SOS, PM, APC,
//!   intermediate escapes, and two-character escapes) count as 0 columns and
//!   are preserved whole as zero-width [`TextCell`]s.
//! * `SUB` (`0x1a`) counts as 1 column (matching xterm and GNOME VTE); all
//!   other control characters count as 0 columns.
//! * Each grapheme cluster has width `0`, `1`, or `2` (East Asian ambiguous
//!   characters count as narrow).

use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

/// A single unit of laid-out terminal text: either a grapheme cluster with
/// width `0`, `1`, or `2`, or a recognized terminal escape sequence with width
/// `0`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextCell<'a> {
    /// The slice of text for this cluster or escape sequence.
    pub text: &'a str,
    /// Display width in terminal columns (`0`, `1`, or `2`).
    pub width: usize,
}

impl<'a> TextCell<'a> {
    /// Creates a new [`TextCell`].
    pub const fn new(text: &'a str, width: usize) -> Self {
        Self { text, width }
    }
}

/// Returns `true` if every byte in `text` is printable ASCII (`0x20..=0x7e`).
#[inline]
pub fn is_printable_ascii(text: &str) -> bool {
    text.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

/// Returns the terminal display width of `text` in columns, skipping standard
/// terminal escape sequences.
pub fn display_width(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }
    if is_printable_ascii(text) {
        return text.len();
    }

    let bytes = text.as_bytes();
    let mut total = 0usize;
    let mut run_start = 0usize;
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == 0x1b {
            let esc_len = escape_length_at(text, i);
            if esc_len > 0 {
                total += width_of_clusters(&text[run_start..i]);
                i += esc_len;
                run_start = i;
                continue;
            }
        }
        i += 1;
    }

    total + width_of_clusters(&text[run_start..])
}

/// Splits `text` into its [`TextCell`]s: grapheme clusters with their column
/// widths and recognized terminal escape sequences as zero-width cells.
pub fn cells(text: &str) -> Vec<TextCell<'_>> {
    if text.is_empty() {
        return Vec::new();
    }
    if is_printable_ascii(text) {
        return (0..text.len())
            .map(|i| TextCell::new(&text[i..i + 1], 1))
            .collect();
    }

    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut run_start = 0usize;
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == 0x1b {
            let esc_len = escape_length_at(text, i);
            if esc_len > 0 {
                push_clusters(&text[run_start..i], &mut out);
                out.push(TextCell::new(&text[i..i + esc_len], 0));
                i += esc_len;
                run_start = i;
                continue;
            }
        }
        i += 1;
    }

    push_clusters(&text[run_start..], &mut out);
    out
}

/// Appends the grapheme-cluster cells of `run` (containing no recognized escape
/// sequences) to `out`.
fn push_clusters<'a>(run: &'a str, out: &mut Vec<TextCell<'a>>) {
    if run.is_empty() {
        return;
    }
    if is_printable_ascii(run) {
        out.reserve(run.len());
        for i in 0..run.len() {
            out.push(TextCell::new(&run[i..i + 1], 1));
        }
        return;
    }
    for cluster in run.graphemes(true) {
        out.push(TextCell::new(cluster, width_of_cluster(cluster)));
    }
}

/// Returns the display width of `run` (containing no recognized escape
/// sequences).
fn width_of_clusters(run: &str) -> usize {
    if run.is_empty() {
        return 0;
    }
    if is_printable_ascii(run) {
        return run.len();
    }
    run.graphemes(true).map(width_of_cluster).sum()
}

/// Computes the column width (`0`, `1`, or `2`) of a single grapheme cluster.
fn width_of_cluster(cluster: &str) -> usize {
    if cluster == "\x1a" {
        return 1;
    }
    if cluster.len() == 1 {
        let b = cluster.as_bytes()[0];
        return usize::from((0x20..=0x7e).contains(&b));
    }

    // Keycap sequences (`[0-9#*]\u{fe0f}?\u{20e3}`) and explicit emoji
    // presentation (`\u{fe0f}`) or regional-indicator flag pairs render at
    // width 2 in terminals matching `string-width` 8.x.
    let w = UnicodeWidthStr::width(cluster);
    if w >= 2 {
        return 2;
    }

    let mut chars = cluster.chars();
    let first = chars.next();
    let second = chars.next();
    if let (Some(c1), Some(c2)) = (first, second)
        && is_regional_indicator(c1)
        && is_regional_indicator(c2)
    {
        return 2;
    }

    if cluster.contains('\u{20e3}') {
        return 2;
    }

    w.min(2)
}

#[inline]
const fn is_regional_indicator(c: char) -> bool {
    let cp = c as u32;
    cp >= 0x1f1e6 && cp <= 0x1f1ff
}

/// Measures a standard terminal escape sequence starting at byte index `at`
/// (where `text.as_bytes()[at] == 0x1b`), returning its byte length or `0` if
/// no recognized sequence starts there.
fn escape_length_at(text: &str, at: usize) -> usize {
    let bytes = text.as_bytes();
    let Some(&next) = bytes.get(at + 1) else {
        return 0;
    };

    match next {
        // CSI: `ESC [` + params (`0x30..=0x3f`) + intermediates (`0x20..=0x2f`)
        // + final (`0x40..=0x7e`).
        b'[' => {
            let mut i = at + 2;
            while i < bytes.len() && (0x30..=0x3f).contains(&bytes[i]) {
                i += 1;
            }
            while i < bytes.len() && (0x20..=0x2f).contains(&bytes[i]) {
                i += 1;
            }
            match bytes.get(i) {
                Some(&final_byte) if (0x40..=0x7e).contains(&final_byte) => i + 1 - at,
                _ => 0,
            }
        }
        // OSC: `ESC ]`, terminated by `BEL` or `ESC \`.
        b']' => control_string_length_at(bytes, at, true),
        // DCS, SOS, PM, APC: `ESC P`, `ESC X`, `ESC ^`, `ESC _`.
        b'P' | b'X' | b'^' | b'_' => control_string_length_at(bytes, at, false),
        // Escape with intermediate bytes (`0x20..=0x2f`).
        0x20..=0x2f => intermediate_escape_length_at(text, at),
        // Two-character escape (`ESC` + `0x30..=0x7e`).
        0x30..=0x7e => 2,
        _ => 0,
    }
}

/// Measures a control string (OSC, DCS, SOS, PM, APC) starting at byte index
/// `at`.
fn control_string_length_at(bytes: &[u8], at: usize, is_osc: bool) -> usize {
    let mut i = at + 2;
    while i < bytes.len() {
        let b = bytes[i];
        if b == 0x07 && is_osc {
            return i + 1 - at;
        }
        if b == 0x1b {
            return if bytes.get(i + 1) == Some(&b'\\') {
                i + 2 - at
            } else {
                i - at
            };
        }
        if b == 0x18 || b == 0x1a {
            return i - at;
        }
        i += 1;
    }
    bytes.len() - at
}

/// Measures an escape sequence with intermediate bytes starting at byte index
/// `at`.
fn intermediate_escape_length_at(text: &str, at: usize) -> usize {
    let rest = &text[at + 2..];
    for (offset, ch) in rest.char_indices() {
        let code = ch as u32;
        if code == 0x1b || code == 0x18 || code == 0x1a {
            return 2 + offset;
        }
        if (0x30..=0x7e).contains(&code) || (0xb0..=0xfe).contains(&code) || code > 0xff {
            return 2 + offset + ch.len_utf8();
        }
    }
    text.len() - at
}

#[cfg(test)]
mod tests {
    use super::{TextCell, cells, display_width, is_printable_ascii};

    #[test]
    fn printable_ascii_fast_path() {
        assert!(is_printable_ascii(""));
        assert!(is_printable_ascii("hello ~ world!"));
        assert!(!is_printable_ascii("a\nb"));
        assert!(!is_printable_ascii("é"));
        assert_eq!(display_width("hello"), 5);
    }

    #[test]
    fn wide_emoji_combining_and_controls() {
        // Fixtures matching `src/flan-js/text-width/test/TextWidth.test.js`.
        assert_eq!(display_width(""), 0);
        assert_eq!(display_width("e\u{0301}"), 1);
        assert_eq!(display_width("漢"), 2);
        assert_eq!(display_width("😀"), 2);
        assert_eq!(display_width("👨‍👩‍👧"), 2);
        assert_eq!(display_width("❤️"), 2);
        assert_eq!(display_width("🇺🇸"), 2);
        assert_eq!(display_width("1\u{fe0f}\u{20e3}"), 2);
        assert_eq!(display_width("\x00\t\n\x7f"), 0);
        assert_eq!(display_width("\x1a"), 1);
        assert_eq!(display_width("a\x1ab"), 3);
    }

    #[test]
    fn skips_csi_osc_control_strings_and_intermediates() {
        // SGR CSI sequence.
        let sgr = "\x1b[1;31mhi\x1b[0m";
        assert_eq!(display_width(sgr), 2);
        assert_eq!(
            cells(sgr),
            vec![
                TextCell::new("\x1b[1;31m", 0),
                TextCell::new("h", 1),
                TextCell::new("i", 1),
                TextCell::new("\x1b[0m", 0),
            ]
        );

        // OSC ended by BEL and by ST (`ESC \`).
        assert_eq!(display_width("\x1b]0;title\x07ok"), 2);
        assert_eq!(
            display_width("\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\"),
            4
        );

        // DCS does not end on BEL; aborted by SUB (width 1).
        assert_eq!(display_width("\x1bPa\x07still-payload\x1ab"), 2);
        assert_eq!(
            cells("\x1b]a\x1ab"),
            vec![
                TextCell::new("\x1b]a", 0),
                TextCell::new("\x1a", 1),
                TextCell::new("b", 1),
            ]
        );

        // Character set designation `ESC ( B` and two-char `ESC 7`.
        assert_eq!(display_width("\x1b(Babc\x1b7"), 3);

        // Bare trailing ESC is width 0.
        assert_eq!(display_width("a\x1b"), 1);

        // Fixtures from `conformance/fval1/types/string/string-methods/value-7.fval`.
        assert_eq!(display_width("\x1b]0;abc\x1b[1mdef\x07x"), 4);
        assert_eq!(display_width("\x1b]0;never ends"), 0);
        assert_eq!(display_width("\x1b]8;;http://x link\x1b[0m"), 0);
        assert_eq!(display_width("\x1bPabc\x07def"), 0);
        assert_eq!(display_width("\x1b]0;abc\x1b]0;t\x07x"), 1);
        assert_eq!(display_width("\x1b]0;t\x1b\\x"), 1);
        assert_eq!(display_width("\x1b_abc\x18x\x1ay"), 3);
    }
}
