//! OSC 11 background-color query and DA1 sentinel reply parser.
//!
//! Based on `src/flan-js/cli-common/export/ColorMode.js` and
//! `src/flan-js/cli-common/export/TerminalReply.js`.

use crate::color::Rgb;

/// OSC 11 background-color query (`ESC ] 11 ; ? BEL`).
pub const OSC11_QUERY: &[u8] = b"\x1b]11;?\x07";

/// Primary Device Attributes (DA1) sentinel query (`ESC [ c`).
pub const DA1_QUERY: &[u8] = b"\x1b[c";

/// Combined query sent to `/dev/tty`: OSC 11 followed immediately by DA1.
pub const TERMINAL_QUERY: &[u8] = b"\x1b]11;?\x07\x1b[c";

/// Result of scanning bytes read from the controlling terminal.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScanResult {
    /// Whether the DA1 sentinel reply was seen (exchange complete).
    pub complete: bool,
    /// Parsed background color from the OSC 11 reply, if present and
    /// well-formed.
    pub color: Option<Rgb>,
    /// Bytes outside the replies (typed-ahead user input, in order).
    pub input: Vec<u8>,
}

/// Parses an OSC 11 reply (`ESC ] 11 ; rgb:<R>/<G>/<B>` terminated by `BEL` or
/// `ESC \`) from `bytes`, ignoring surrounding bytes.
pub fn parse_osc_reply(bytes: &[u8]) -> Option<Rgb> {
    let (start, end, color) = find_osc_reply(bytes)?;
    let _ = (start, end);
    color
}

/// Scans `bytes` read from `/dev/tty`, extracting any OSC 11 reply before the
/// DA1 sentinel, detecting exchange completion, stripping replies (and any
/// trailing partial reply when incomplete), and returning remaining user input.
pub fn scan_terminal_reply(bytes: &[u8]) -> ScanResult {
    let da1 = find_da1_reply(bytes);
    let osc_slice = match da1 {
        Some((start, _)) => &bytes[..start],
        None => bytes,
    };
    let osc = find_osc_reply(osc_slice);

    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut color = None;

    if let Some((start, end, parsed)) = osc {
        color = parsed;
        spans.push((start, end));
    }

    if let Some((start, end)) = da1 {
        spans.push((start, end));
    } else {
        let tail_start = osc.map_or(0, |(_, end, _)| end);
        if let Some(rel_start) = find_partial_reply(&bytes[tail_start..]) {
            spans.push((tail_start + rel_start, bytes.len()));
        }
    }

    let input = without_spans(bytes, &spans);
    ScanResult {
        complete: da1.is_some(),
        color,
        input,
    }
}

/// Finds the first complete DA1 reply `ESC [ ? [0-9;]* c`.
fn find_da1_reply(bytes: &[u8]) -> Option<(usize, usize)> {
    let mut i = 0;
    while i + 3 < bytes.len() {
        if bytes[i] == 0x1b && bytes[i + 1] == b'[' && bytes[i + 2] == b'?' {
            let mut j = i + 3;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b';') {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'c' {
                return Some((i, j + 1));
            }
        }
        i += 1;
    }
    None
}

/// Finds the first complete OSC 11 reply `ESC ] 11 ; ... (BEL | ESC \)`.
///
/// Mirrors `ColorMode.REPLY_REGEX`:
/// `\x1b\]11;(?:rgb:([0-9a-fA-F]{1,4})/([0-9a-fA-F]{1,4})/([0-9a-fA-F]{1,4})|[^\x07\x1b]*)(?:\x07|\x1b\\)`
fn find_osc_reply(bytes: &[u8]) -> Option<(usize, usize, Option<Rgb>)> {
    let prefix = b"\x1b]11;";
    let mut i = 0;
    while i + prefix.len() <= bytes.len() {
        if &bytes[i..i + prefix.len()] == prefix {
            let payload_start = i + prefix.len();
            let mut j = payload_start;
            while j < bytes.len() && bytes[j] != 0x07 && bytes[j] != 0x1b {
                j += 1;
            }
            let end = if j < bytes.len() && bytes[j] == 0x07 {
                Some(j + 1)
            } else if j + 1 < bytes.len() && bytes[j] == 0x1b && bytes[j + 1] == b'\\' {
                Some(j + 2)
            } else {
                None
            };
            if let Some(end) = end {
                let color = parse_rgb_payload(&bytes[payload_start..j]);
                return Some((i, end, color));
            }
        }
        i += 1;
    }
    None
}

fn parse_rgb_payload(payload: &[u8]) -> Option<Rgb> {
    let rest = payload.strip_prefix(b"rgb:")?;
    let mut parts = rest.split(|&b| b == b'/');
    let r = parse_hex_component(parts.next()?)?;
    let g = parse_hex_component(parts.next()?)?;
    let b = parse_hex_component(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    Some(Rgb::new(r, g, b))
}

fn parse_hex_component(bytes: &[u8]) -> Option<u8> {
    if bytes.is_empty() || bytes.len() > 4 {
        return None;
    }
    for &b in bytes {
        if !b.is_ascii_hexdigit() {
            return None;
        }
    }
    if bytes.len() == 1 {
        let d = hex_val(bytes[0]);
        Some((d << 4) | d)
    } else {
        Some((hex_val(bytes[0]) << 4) | hex_val(bytes[1]))
    }
}

#[inline]
fn hex_val(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        b'A'..=b'F' => b - b'A' + 10,
        _ => unreachable!(),
    }
}

/// Matches `TerminalReply.#PARTIAL_REPLY_REGEX` anchored at end of `bytes`:
/// `\x1b(?:\](?:1(?:1(?:;[^\x07]*)?)?)?|\[(?:\?[0-9;]*)?)?$`
fn find_partial_reply(bytes: &[u8]) -> Option<usize> {
    for i in 0..bytes.len() {
        if bytes[i] == 0x1b && is_partial_reply_at(&bytes[i..]) {
            return Some(i);
        }
    }
    None
}

fn is_partial_reply_at(slice: &[u8]) -> bool {
    if slice.is_empty() || slice[0] != 0x1b {
        return false;
    }
    let rest = &slice[1..];
    if rest.is_empty() {
        return true;
    }
    match rest[0] {
        b']' => {
            let after = &rest[1..];
            if after.is_empty() || after == b"1" || after == b"11" {
                return true;
            }
            if let Some(payload) = after.strip_prefix(b"11;") {
                return !payload.contains(&0x07);
            }
            false
        }
        b'[' => {
            let after = &rest[1..];
            if after.is_empty() {
                return true;
            }
            if let Some(params) = after.strip_prefix(b"?") {
                return params.iter().all(|&b| b.is_ascii_digit() || b == b';');
            }
            false
        }
        _ => false,
    }
}

fn without_spans(bytes: &[u8], spans: &[(usize, usize)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0usize;
    for &(start, end) in spans {
        out.extend_from_slice(&bytes[at..start]);
        at = end;
    }
    out.extend_from_slice(&bytes[at..]);
    out
}
