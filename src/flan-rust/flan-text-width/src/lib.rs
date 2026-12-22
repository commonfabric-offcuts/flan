//! Terminal display width and grapheme-cluster cell segmentation.
//!
//! Based on `src/flan-js/text-width/export/TextWidth.js`,
//! `src/flan-js/text-width/export/TextCell.js`, and the normative rules in
//! `src/flan-system/skeletons/core/base/String.flan` ("Display width" and
//! "The width of a grapheme cluster"). The per-cluster width rules are based on
//! those of Sindre Sorhus's `string-width` (MIT license; see `README.md`).
//!
//! Every stretch of text between standard terminal escape sequences is split
//! into grapheme clusters (see [`Clusters`]), and each cluster is measured as
//! `0`, `1`, or `2` monospace columns. Escape sequences are emitted as
//! zero-width cells so a renderer can round-trip them intact.

use flan_util::{Wtf8Buf, Wtf8String};
use icu_properties::props::{
    DefaultIgnorableCodePoint, EastAsianWidth, EmojiModifier, EmojiModifierBase,
    ExtendedPictographic, GeneralCategory, GraphemeClusterBreak, HangulSyllableType,
    PrependedConcatenationMark,
};
use icu_properties::{CodePointMapData, CodePointSetData};
use unicode_segmentation::{Graphemes, UnicodeSegmentation};

/// One terminal cell: either a grapheme cluster or a zero-width escape
/// sequence, paired with its display width (`0`, `1`, or `2`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextCell<'a> {
    /// The slice of the source text forming this cell.
    pub text: &'a str,
    /// The display width in columns (`0`, `1`, or `2`).
    pub width: usize,
}

/// Returns `true` iff every byte in `text` is printable ASCII (`0x20..=0x7e`).
///
/// Each printable ASCII character is a single 1-column grapheme cluster with no
/// escape sequences, so its display width equals its byte length.
#[inline]
pub fn is_printable_ascii(text: &str) -> bool {
    text.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

/// Computes the display width of UTF-8 `text` in terminal columns.
pub fn display_width(text: &str) -> usize {
    if is_printable_ascii(text) {
        return text.len();
    }

    let bytes = text.as_bytes();
    let mut result = 0usize;
    let mut run_start = 0usize;
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == 0x1b {
            let len = escape_length_at(text, i);
            if len > 0 {
                result += width_of_clusters(&text[run_start..i]);
                i += len;
                run_start = i;
                continue;
            }
        }
        i += 1;
    }

    result + width_of_clusters(&text[run_start..])
}

/// Computes the display width of a [`Wtf8String`] (which may contain unpaired
/// UTF-16 surrogates) in terminal columns.
pub fn display_width_wtf8(text: &Wtf8String) -> usize {
    if let Some(s) = text.as_str() {
        return display_width(s);
    }

    let bytes = text.as_bytes();
    let mut result = 0usize;
    let mut run_start = 0usize;
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == 0x1b {
            let len = escape_length_at_wtf8(bytes, i);
            if len > 0 {
                result += width_of_wtf8_run(&bytes[run_start..i]);
                i += len;
                run_start = i;
                continue;
            }
        }
        i += 1;
    }

    result + width_of_wtf8_run(&bytes[run_start..])
}

/// Truncates a [`Wtf8String`] to at most `max_width` display columns on a
/// grapheme-cluster boundary, keeping zero-width ECMA-48 escape sequences and
/// never splitting a grapheme cluster or control string when lone surrogates
/// appear anywhere in `text`.
pub fn truncate_wtf8_to_width(text: &Wtf8String, max_width: usize) -> Wtf8String {
    if let Some(s) = text.as_str() {
        if display_width(s) <= max_width {
            return text.clone();
        }
        let mut out = String::new();
        let mut width = 0usize;
        for cell in cells(s) {
            if width + cell.width > max_width {
                break;
            }
            out.push_str(cell.text);
            width += cell.width;
        }
        return Wtf8String::from(out);
    }

    if display_width_wtf8(text) <= max_width {
        return text.clone();
    }

    let bytes = text.as_bytes();
    let mut width = 0usize;
    let mut cut_byte = 0usize;
    let mut run_start = 0usize;
    let mut i = 0usize;
    let mut stopped = false;

    while i < bytes.len() {
        if bytes[i] == 0x1b {
            let esc_len = escape_length_at_wtf8(bytes, i);
            if esc_len > 0 {
                if i > run_start {
                    let (used, stopped_here, run_cut) =
                        truncate_wtf8_run(&bytes[run_start..i], width, max_width);
                    width = used;
                    cut_byte = run_start + run_cut;
                    if stopped_here {
                        stopped = true;
                        break;
                    }
                }
                // Escape sequences have zero display width and are kept whole.
                i += esc_len;
                cut_byte = i;
                run_start = i;
                continue;
            }
        }
        i += 1;
    }

    if !stopped && run_start < bytes.len() {
        let (_, _, run_cut) = truncate_wtf8_run(&bytes[run_start..], width, max_width);
        cut_byte = run_start + run_cut;
    }

    wtf8_prefix_bytes(text, cut_byte)
}

/// Walks a WTF-8 run without escape sequences, accumulating cluster widths up
/// to `max_width`. Returns `(final_width, hit_limit, byte_len_kept)`.
fn truncate_wtf8_run(bytes: &[u8], mut width: usize, max_width: usize) -> (usize, bool, usize) {
    let mut sanitized = Vec::with_capacity(bytes.len());
    let mut has_surrogate = false;
    let mut i = 0usize;
    while i < bytes.len() {
        if is_wtf8_surrogate_at(bytes, i) {
            sanitized.extend_from_slice(&[0xef, 0xbf, 0xbd]);
            has_surrogate = true;
            i += 3;
        } else {
            sanitized.push(bytes[i]);
            i += 1;
        }
    }

    let text = std::str::from_utf8(&sanitized).expect(
        "well-formed WTF-8 with every 3-byte lone surrogate replaced by U+FFFD is valid UTF-8",
    );

    let mut kept = 0usize;
    for (offset, cluster) in cluster_indices(text) {
        let w = if has_surrogate {
            cluster_width(cluster, Some(&bytes[offset..offset + cluster.len()]))
        } else {
            cluster_width(cluster, None)
        };
        if width + w > max_width {
            return (width, true, kept);
        }
        width += w;
        kept = offset + cluster.len();
    }
    (width, false, kept)
}

/// Rebuilds the prefix of `text` spanning `cut_byte` WTF-8 bytes (which is
/// guaranteed to fall on a code-point boundary).
fn wtf8_prefix_bytes(text: &Wtf8String, cut_byte: usize) -> Wtf8String {
    if cut_byte == 0 {
        return Wtf8String::empty();
    }
    if cut_byte >= text.byte_len() {
        return text.clone();
    }
    let mut buf = Wtf8Buf::with_capacity(cut_byte);
    for cp in text.code_points() {
        let _ = buf.push_code_point(cp);
        if buf.byte_len() >= cut_byte {
            break;
        }
    }
    buf.into_string()
}

/// Returns a streaming iterator over the [`TextCell`]s of `text` in order.
pub fn cells(text: &str) -> Cells<'_> {
    Cells::new(text)
}

/// Streaming iterator over the grapheme-cluster and escape-sequence cells of a
/// string slice.
pub struct Cells<'a> {
    text: &'a str,
    pos: usize,
    run_clusters: Option<Clusters<'a>>,
    pending_escape: Option<&'a str>,
}

impl<'a> Cells<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            pos: 0,
            run_clusters: None,
            pending_escape: None,
        }
    }
}

impl<'a> Iterator for Cells<'a> {
    type Item = TextCell<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if let Some(clusters) = self.run_clusters.as_mut() {
                if let Some(cluster) = clusters.next() {
                    return Some(TextCell {
                        text: cluster,
                        width: cluster_width(cluster, None),
                    });
                }
                self.run_clusters = None;
            }

            if let Some(esc) = self.pending_escape.take() {
                return Some(TextCell {
                    text: esc,
                    width: 0,
                });
            }

            if self.pos >= self.text.len() {
                return None;
            }

            // Scan forward from `self.pos` for the next recognized escape
            // sequence.
            let bytes = self.text.as_bytes();
            let run_start = self.pos;
            let mut i = run_start;
            let mut found_escape = None;

            while i < bytes.len() {
                if bytes[i] == 0x1b {
                    let len = escape_length_at(self.text, i);
                    if len > 0 {
                        found_escape = Some((i, len));
                        break;
                    }
                }
                i += 1;
            }

            match found_escape {
                Some((esc_start, esc_len)) => {
                    self.pos = esc_start + esc_len;
                    self.pending_escape = Some(&self.text[esc_start..esc_start + esc_len]);
                    if esc_start > run_start {
                        self.run_clusters = Some(Clusters::new(&self.text[run_start..esc_start]));
                    }
                }
                None => {
                    self.pos = self.text.len();
                    self.run_clusters = Some(Clusters::new(&self.text[run_start..]));
                }
            }
        }
    }
}

/// Iterator over the grapheme clusters of a run containing no recognized escape
/// sequences, as display width takes them: those of UAX #29, except that a skin
/// tone modifier which modifies nothing starts a cluster of its own, since it is
/// drawn as a swatch by itself (UTS #51, "Diversity"). Based on
/// `src/flan-js/text-width/private/ClusterWalker.js`.
struct Clusters<'a> {
    graphemes: Graphemes<'a>,
    /// What is left of the UAX #29 cluster which is being divided.
    rest: &'a str,
}

impl<'a> Clusters<'a> {
    fn new(run: &'a str) -> Self {
        Self {
            graphemes: run.graphemes(true),
            rest: "",
        }
    }
}

impl<'a> Iterator for Clusters<'a> {
    type Item = &'a str;

    fn next(&mut self) -> Option<Self::Item> {
        if self.rest.is_empty() {
            self.rest = self.graphemes.next()?;
        }

        let (cluster, rest) = self.rest.split_at(swatch_or_end(self.rest));

        self.rest = rest;
        Some(cluster)
    }
}

/// The clusters of a run as [`Clusters`] gives them, each with its byte offset.
fn cluster_indices(run: &str) -> impl Iterator<Item = (usize, &str)> {
    Clusters::new(run).scan(0, |end, cluster| {
        let start = *end;

        *end += cluster.len();
        Some((start, cluster))
    })
}

/// Finds the first skin tone modifier which modifies nothing, after the first
/// character of (what is left of) a UAX #29 cluster. What it can modify is an
/// `Emoji_Modifier_Base`, directly before it or with just an emoji presentation
/// selector between the two. Returns its byte offset, or the cluster's length if
/// there is none.
fn swatch_or_end(cluster: &str) -> usize {
    let mut is_after_base = false;
    let mut is_after_selector = false;

    for (offset, ch) in cluster.char_indices() {
        if offset != 0
            && !is_after_base
            && !is_after_selector
            && CodePointSetData::new::<EmojiModifier>().contains(ch)
        {
            return offset;
        }

        is_after_selector = is_after_base && ch == '\u{fe0f}';
        is_after_base = CodePointSetData::new::<EmojiModifierBase>().contains(ch);
    }

    cluster.len()
}

/// Computes the display width of a run containing no recognized escape
/// sequences.
fn width_of_clusters(run: &str) -> usize {
    if run.is_empty() {
        return 0;
    }
    if is_printable_ascii(run) {
        return run.len();
    }
    Clusters::new(run).map(|c| cluster_width(c, None)).sum()
}

/// Returns `true` if `bytes[at..]` begins a 3-byte WTF-8 unpaired surrogate
/// (`0xED 0xA0..=0xBF 0x80..=0xBF`).
#[inline]
fn is_wtf8_surrogate_at(bytes: &[u8], at: usize) -> bool {
    bytes.get(at) == Some(&0xed)
        && bytes.get(at + 1).is_some_and(|b| (0xa0..=0xbf).contains(b))
        && bytes.get(at + 2).is_some()
}

/// Computes the display width of a WTF-8 run containing no recognized escape
/// sequences.
///
/// Mirrors `Intl.Segmenter`'s handling of lone surrogates: each 3-byte lone
/// surrogate has grapheme break class `Other`, so replacing each lone
/// surrogate with `U+FFFD` (also 3 bytes in UTF-8, break class `Other`) keeps
/// identical byte offsets while allowing Prepend characters and combining
/// marks to attach across the surrogate; each stand-in position is then
/// treated as invisible (`Cs`) during cluster measurement while genuine
/// `U+FFFD` characters keep width 1.
fn width_of_wtf8_run(bytes: &[u8]) -> usize {
    if bytes.is_empty() {
        return 0;
    }

    let mut sanitized = Vec::with_capacity(bytes.len());
    let mut has_surrogate = false;
    let mut i = 0usize;
    while i < bytes.len() {
        if is_wtf8_surrogate_at(bytes, i) {
            // `U+FFFD` in UTF-8 is 3 bytes (`0xEF 0xBF 0xBD`), matching the
            // 3-byte WTF-8 surrogate length so byte offsets stay aligned.
            sanitized.extend_from_slice(&[0xef, 0xbf, 0xbd]);
            has_surrogate = true;
            i += 3;
        } else {
            sanitized.push(bytes[i]);
            i += 1;
        }
    }

    let text = std::str::from_utf8(&sanitized).expect(
        "well-formed WTF-8 with every 3-byte lone surrogate replaced by U+FFFD is valid UTF-8",
    );
    if !has_surrogate {
        return width_of_clusters(text);
    }

    cluster_indices(text)
        .map(|(offset, cluster)| {
            cluster_width(cluster, Some(&bytes[offset..offset + cluster.len()]))
        })
        .sum()
}

/// Measures a standard terminal escape sequence starting at `ESC` (`0x1b`) at
/// byte offset `at` in `text`, returning its byte length (`0` if `ESC` does not
/// start a recognized sequence).
fn escape_length_at(text: &str, at: usize) -> usize {
    escape_length_at_wtf8(text.as_bytes(), at)
}

/// Byte-level escape sequence recognizer shared by UTF-8 and WTF-8 inputs.
///
/// Mirrors `TextWidth.#escapeLengthAt`, `#intermediateEscapeLengthAt`, and
/// `#controlStringLengthAt` from `src/flan-js/text-width/export/TextWidth.js`.
fn escape_length_at_wtf8(bytes: &[u8], at: usize) -> usize {
    let Some(&next) = bytes.get(at + 1) else {
        return 0;
    };

    if next == b'[' {
        // CSI: ESC [ <params 0x30..=0x3f>* <intermediates 0x20..=0x2f>* <final 0x40..=0x7e>
        let mut i = at + 2;
        while let Some(&b) = bytes.get(i) {
            if (0x30..=0x3f).contains(&b) {
                i += 1;
            } else {
                break;
            }
        }
        while let Some(&b) = bytes.get(i) {
            if (0x20..=0x2f).contains(&b) {
                i += 1;
            } else {
                break;
            }
        }
        if let Some(&b) = bytes.get(i)
            && (0x40..=0x7e).contains(&b)
        {
            return i + 1 - at;
        }
        return 0;
    }

    if next == b']' {
        return control_string_length_at(bytes, at, true);
    }

    if matches!(next, b'P' | b'X' | b'^' | b'_') {
        return control_string_length_at(bytes, at, false);
    }

    if (0x20..=0x2f).contains(&next) {
        return intermediate_escape_length_at(bytes, at);
    }

    if (0x30..=0x7e).contains(&next) {
        return 2;
    }

    0
}

/// Measures an escape sequence with intermediate bytes (`ESC 0x20..=0x2f ...`).
fn intermediate_escape_length_at(bytes: &[u8], at: usize) -> usize {
    let mut i = at + 2;
    while i < bytes.len() {
        let (cp, step) = decode_wtf8_code_point(bytes, i);
        if matches!(cp, 0x18 | 0x1a | 0x1b) {
            return i - at;
        }
        if (0x30..=0x7e).contains(&cp) || (0xb0..=0xfe).contains(&cp) || cp > 0xff {
            return i + step - at;
        }
        i += step;
    }
    bytes.len() - at
}

/// Measures a control string (`OSC`, `DCS`, `SOS`, `PM`, or `APC`).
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

/// Decodes one code point (including unpaired surrogates) from WTF-8 `bytes`
/// at `at`, returning `(code_point, byte_len)`.
#[inline]
fn decode_wtf8_code_point(bytes: &[u8], at: usize) -> (u32, usize) {
    let b0 = bytes[at];
    if b0 < 0x80 {
        return (u32::from(b0), 1);
    }
    if b0 < 0xe0 && at + 1 < bytes.len() {
        let cp = ((u32::from(b0 & 0x1f)) << 6) | u32::from(bytes[at + 1] & 0x3f);
        return (cp, 2);
    }
    if b0 < 0xf0 && at + 2 < bytes.len() {
        let cp = ((u32::from(b0 & 0x0f)) << 12)
            | ((u32::from(bytes[at + 1] & 0x3f)) << 6)
            | u32::from(bytes[at + 2] & 0x3f);
        return (cp, 3);
    }
    if at + 3 < bytes.len() {
        let cp = ((u32::from(b0 & 0x07)) << 18)
            | ((u32::from(bytes[at + 1] & 0x3f)) << 12)
            | ((u32::from(bytes[at + 2] & 0x3f)) << 6)
            | u32::from(bytes[at + 3] & 0x3f);
        return (cp, 4);
    }
    (u32::from(b0), 1)
}

/// Computes the display width (`0`, `1`, or `2`) of a single grapheme cluster, as
/// [`Clusters`] gives it, per `String.flan` ("The width of a grapheme cluster").
/// Based on `src/flan-js/text-width/private/ClusterWidth.js`.
///
/// When `raw_wtf8` is `Some`, its byte offsets align with `cluster` and any
/// position holding a WTF-8 lone surrogate is treated as invisible (`Cs`).
fn cluster_width(cluster: &str, raw_wtf8: Option<&[u8]>) -> usize {
    if cluster == "\x1a" {
        return 1;
    }

    // The width by the visible characters alone: none, if there are none; two,
    // if one is wide, or attaches to one before it; and otherwise one.
    let mut width = 0usize;
    let mut jamo = 0usize;
    let mut pictographs = 0usize;

    for (offset, ch) in cluster.char_indices() {
        if raw_wtf8.is_some_and(|raw| is_wtf8_surrogate_at(raw, offset)) {
            continue;
        }
        if !is_invisible(ch) {
            width = if is_wide_or_fullwidth(ch) || (width != 0 && is_attached(ch)) {
                2
            } else {
                width.max(1)
            };
        }
        if is_hangul_jamo(ch) {
            jamo += 1;
        }
        if is_extended_pictographic(ch) {
            pictographs += 1;
        }
    }

    if width != 1 {
        return width;
    }

    // A narrow cluster is still double if it is a syllable or an emoji. (A
    // stand-in for a lone surrogate is in no emoji, so needs no test here.)
    if jamo >= 2 || pictographs >= 2 || is_rgi_emoji(cluster) || is_bare_keycap(cluster) {
        2
    } else {
        1
    }
}

/// Returns `true` if `ch` is not drawn. A `Prepended_Concatenation_Mark` is,
/// though its general category is `Cf`.
#[inline]
fn is_invisible(ch: char) -> bool {
    let cp = u32::from(ch);
    if (0x20..=0x7e).contains(&cp) {
        return false;
    }
    if CodePointSetData::new::<DefaultIgnorableCodePoint>().contains(ch) {
        return true;
    }
    match CodePointMapData::<GeneralCategory>::new().get(ch) {
        GeneralCategory::Control
        | GeneralCategory::NonspacingMark
        | GeneralCategory::EnclosingMark => true,
        GeneralCategory::Format => {
            !CodePointSetData::new::<PrependedConcatenationMark>().contains(ch)
        }
        _ => false,
    }
}

/// Returns `true` if `ch` attaches to the character before it.
#[inline]
fn is_attached(ch: char) -> bool {
    matches!(
        CodePointMapData::<GraphemeClusterBreak>::new().get(ch),
        GraphemeClusterBreak::Extend | GraphemeClusterBreak::SpacingMark
    )
}

#[inline]
fn is_wide_or_fullwidth(ch: char) -> bool {
    matches!(
        CodePointMapData::<EastAsianWidth>::new().get(ch),
        EastAsianWidth::Wide | EastAsianWidth::Fullwidth
    )
}

#[inline]
fn is_extended_pictographic(ch: char) -> bool {
    CodePointSetData::new::<ExtendedPictographic>().contains(ch)
}

/// Returns `true` if `ch` is a Hangul jamo, a filler included.
#[inline]
fn is_hangul_jamo(ch: char) -> bool {
    matches!(
        CodePointMapData::<HangulSyllableType>::new().get(ch),
        HangulSyllableType::LeadingJamo
            | HangulSyllableType::VowelJamo
            | HangulSyllableType::TrailingJamo
    )
}

#[inline]
fn is_keycap_base(ch: char) -> bool {
    matches!(ch, '0'..='9' | '#' | '*')
}

/// Matches Unicode `RGI_Emoji` (fully qualified single emoji, emoji
/// presentation sequences, keycaps, flags, skin-tone modifier sequences, tag
/// sequences, and ZWJ sequences) via the `emojis` crate, which leaves out the
/// skin tones and the kinds of hair on their own. Those are East Asian Wide, so
/// they measure `2` without this.
#[inline]
fn is_rgi_emoji(cluster: &str) -> bool {
    emojis::get(cluster).is_some_and(|e| e.as_str() == cluster)
}

/// Returns `true` if `cluster` is a keycap which lacks its variation selector.
fn is_bare_keycap(cluster: &str) -> bool {
    let mut chars = cluster.chars();

    matches!(
        (chars.next(), chars.next(), chars.next()),
        (Some(c0), Some('\u{20e3}'), None) if is_keycap_base(c0)
    )
}

#[cfg(test)]
mod tests {
    use flan_util::{Wtf8Buf, Wtf8String};

    use super::{
        TextCell, cells, display_width, display_width_wtf8, is_printable_ascii,
        truncate_wtf8_to_width,
    };

    #[test]
    fn measures_single_cells_and_string_flan_examples() {
        let cases: &[(&str, usize)] = &[
            ("a", 1),
            ("字", 2),
            ("Ａ", 2),
            ("ｱ", 1),
            ("ｶﾞ", 2),
            ("\u{0301}", 0),
            ("e\u{0301}", 1),
            ("\u{fe0f}", 0),
            ("\u{1f600}", 2),
            ("\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}", 2),
            ("\u{1f1fa}\u{1f1f8}", 2),
            ("\u{1f44d}\u{1f3fd}", 2),
            ("\u{2764}", 1),
            ("\u{2764}\u{fe0f}", 2),
            ("1\u{fe0f}\u{20e3}", 2),
            ("1\u{20e3}", 2),
            ("한", 2),
            ("\u{26e3}", 1),
            ("\u{200b}", 0),
            ("\u{200d}", 0),
            ("\t", 0),
            ("\0", 0),
            ("\x7f", 0),
            ("\x18", 0),
            ("\x1a", 1),
            ("\r\n", 0),
            // Examples from String.flan:
            ("\u{231a}\u{fe0e}", 2),
            ("\u{00a9}", 1),
            ("\u{00a9}\u{fe0f}", 2),
            ("0\u{fe0f}", 1),
            ("\u{270c}\u{fe0f}\u{1f3fb}", 2),
            ("\u{0e01}\u{0e33}", 2),
            ("\u{0600}", 1),
            ("\u{0600}\u{6f22}", 2),
            ("\u{115f}\u{1161}", 2),
            ("\u{115f}\u{1160}", 0),
            ("\u{0915}\u{094d}\u{0937}", 1),
            ("\u{1161}", 1),
            ("\u{1100}\u{1161}", 2),
            ("\u{0915}\u{093f}", 2),
            // UK subdivision tag sequences:
            (
                "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}",
                2,
            ),
        ];

        for &(text, expected) in cases {
            let got_cells: Vec<TextCell<'_>> = cells(text).collect();
            assert_eq!(got_cells.len(), 1, "expected 1 cell for {text:?}");
            assert_eq!(got_cells[0].text, text);
            assert_eq!(
                got_cells[0].width, expected,
                "cell width mismatch for {text:?}"
            );
            assert_eq!(
                display_width(text),
                expected,
                "display_width mismatch for {text:?}"
            );
        }
    }

    #[test]
    fn handles_escape_sequences_and_control_strings() {
        let cases: &[(&str, usize, &[&str])] = &[
            ("\x1b[31mab\x1b[0m", 2, &["\x1b[31m", "a", "b", "\x1b[0m"]),
            ("\x1b[?25l", 0, &["\x1b[?25l"]),
            ("\x1b[1 q", 0, &["\x1b[1 q"]),
            ("\x1b[12;3", 5, &["\x1b", "[", "1", "2", ";", "3"]),
            ("\x1bMx", 1, &["\x1bM", "x"]),
            ("x\x1b\\", 1, &["x", "\x1b\\"]),
            ("a\x1b", 1, &["a", "\x1b"]),
            ("\x1b7x", 1, &["\x1b7", "x"]),
            ("\x1b]0;title\x07x", 1, &["\x1b]0;title\x07", "x"]),
            ("\x1b]0;title\x1b\\x", 1, &["\x1b]0;title\x1b\\", "x"]),
            ("\x1bPq\x1b\\x", 1, &["\x1bPq\x1b\\", "x"]),
            ("\x1b]0;unterminated", 0, &["\x1b]0;unterminated"]),
            ("\x1b]a\x18b", 1, &["\x1b]a", "\x18", "b"]),
            ("\x1b]a\x1ab", 2, &["\x1b]a", "\x1a", "b"]),
            ("\x1b(Bx", 1, &["\x1b(B", "x"]),
            ("\x1b(字x", 1, &["\x1b(字", "x"]),
            ("ab\x1b]0;title", 2, &["a", "b", "\x1b]0;title"]),
        ];

        for &(text, expected_width, expected_texts) in cases {
            let got: Vec<TextCell<'_>> = cells(text).collect();
            let got_texts: Vec<&str> = got.iter().map(|c| c.text).collect();
            assert_eq!(got_texts, expected_texts, "cells mismatch for {text:?}");
            assert_eq!(
                display_width(text),
                expected_width,
                "width mismatch for {text:?}"
            );
        }
    }

    #[test]
    fn takes_a_skin_tone_which_modifies_nothing_as_a_cell() {
        let cases: &[(&str, &[(&str, usize)])] = &[
            ("a🏽b", &[("a", 1), ("🏽", 2), ("b", 1)]),
            ("😀🏽", &[("😀", 2), ("🏽", 2)]),
            ("👍🏽🏽", &[("👍🏽", 2), ("🏽", 2)]),
            ("🏽🏽", &[("🏽", 2), ("🏽", 2)]),
            (
                "\u{270c}\u{301}🏽\u{301}",
                &[("\u{270c}\u{301}", 1), ("🏽\u{301}", 2)],
            ),
            ("👩🏽\u{200d}🚀", &[("👩🏽\u{200d}🚀", 2)]),
        ];

        for &(text, expected) in cases {
            let got: Vec<_> = cells(text).map(|c| (c.text, c.width)).collect();
            let total: usize = expected.iter().map(|(_, width)| width).sum();

            assert_eq!(got, expected, "{text:?}");
            assert_eq!(display_width(text), total, "{text:?}");
        }

        // With a lone surrogate in the text, which is measured another way.
        let mut buf = Wtf8Buf::new();
        buf.push_str("a🏽");
        buf.push_code_point(0xd800).unwrap();
        let text = buf.into_string();
        assert_eq!(display_width_wtf8(&text), 3);
        assert_eq!(truncate_wtf8_to_width(&text, 2), Wtf8String::from("a"));
    }

    #[test]
    fn measures_a_joined_emoji_of_any_length() {
        let text = vec!["\u{1f321}"; 1000].join("\u{200d}");

        assert_eq!(display_width(&text), 2);
    }

    #[test]
    fn handles_wtf8_unpaired_surrogates_without_splitting_clusters() {
        let mut buf = Wtf8Buf::new();
        buf.push_str("a");
        buf.push_code_point(0xd800).unwrap();
        buf.push_str("字");
        let s = buf.into_string();
        assert_eq!(display_width_wtf8(&s), 3);

        // Prepend (`U+0D4E`) + lone surrogate (`U+D800`) + SpacingMark
        // (`U+0E33`) forms one grapheme cluster, whose last attaches to its
        // first.
        let mut prep = Wtf8Buf::new();
        prep.push_char('\u{0d4e}');
        prep.push_code_point(0xd800).unwrap();
        prep.push_char('\u{0e33}');
        assert_eq!(display_width_wtf8(&prep.into_string()), 2);

        // Real U+FFFD keeps width 1 next to a lone surrogate of width 0.
        let mut mixed = Wtf8Buf::new();
        mixed.push_char('\u{fffd}');
        mixed.push_code_point(0xd800).unwrap();
        assert_eq!(display_width_wtf8(&mixed.into_string()), 1);

        // Lone surrogate + combining mark is one zero-width cluster.
        let mut comb = Wtf8Buf::new();
        comb.push_code_point(0xd800).unwrap();
        comb.push_char('\u{0301}');
        assert_eq!(display_width_wtf8(&comb.into_string()), 0);

        // Unpaired surrogate inside an OSC control string is zero-width payload.
        let mut osc = Wtf8Buf::new();
        osc.push_str("\x1b]0;");
        osc.push_code_point(0xd800).unwrap();
        osc.push_str("\x07x");
        assert_eq!(display_width_wtf8(&osc.into_string()), 1);

        // Unpaired surrogate as final character of an intermediate escape.
        let mut inter = Wtf8Buf::new();
        inter.push_str("\x1b(");
        inter.push_code_point(0xd800).unwrap();
        inter.push_str("x");
        assert_eq!(display_width_wtf8(&inter.into_string()), 1);

        // Plain valid string fast path.
        assert_eq!(display_width_wtf8(&Wtf8String::from("hello")), 5);
        assert!(is_printable_ascii("hello ~"));
        assert!(!is_printable_ascii("hello\n"));
    }

    #[test]
    fn truncates_wtf8_at_grapheme_and_control_string_boundaries() {
        // Lone surrogate past the cut must not split a preceding ZWJ emoji cluster.
        let mut astro = Wtf8Buf::new();
        astro.push_str("\u{1f469}\u{200d}\u{1f680}x");
        astro.push_code_point(0xd800).unwrap();
        let astro = astro.into_string();
        assert_eq!(
            truncate_wtf8_to_width(&astro, 2),
            Wtf8String::from("\u{1f469}\u{200d}\u{1f680}")
        );
        assert_eq!(truncate_wtf8_to_width(&astro, 1), Wtf8String::empty());

        // Control string across the cut stays intact and zero-width.
        let mut ctrl = Wtf8Buf::new();
        ctrl.push_str("\x1b]0;");
        ctrl.push_code_point(0xd800).unwrap();
        ctrl.push_str("\x07ab\x1b[31mcd");
        let ctrl = ctrl.into_string();
        let mut expected = Wtf8Buf::new();
        expected.push_str("\x1b]0;");
        expected.push_code_point(0xd800).unwrap();
        expected.push_str("\x07ab\x1b[31m");
        assert_eq!(truncate_wtf8_to_width(&ctrl, 2), expected.into_string());

        // Wide CJK cluster that would exceed max_width is omitted whole.
        assert_eq!(
            truncate_wtf8_to_width(&Wtf8String::from("a字b"), 2),
            Wtf8String::from("a")
        );
        assert_eq!(
            truncate_wtf8_to_width(&Wtf8String::from("a字b"), 3),
            Wtf8String::from("a字")
        );
    }
}
