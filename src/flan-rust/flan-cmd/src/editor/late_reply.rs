//! Recognition of late OSC 11 and DA1 terminal replies that arrive at the
//! interactive prompt after the background-color query has stopped waiting.
//!
//! Ported from `src/flan-js/session-editor/private/LateReply.js`.

/// Maximum length in Unicode characters of a late reply that is dropped whole
/// (inclusive of `ESC` and its terminator).
pub const MAX_LENGTH: usize = 64;

/// Returns `true` iff `text` is a proper prefix of an OSC 11 or DA1 terminal
/// reply, strictly shorter than [`MAX_LENGTH`] characters.
///
/// Matches `LateReply.isStart()` in `src/flan-js/session-editor/private/LateReply.js`:
/// `^\x1b(?:\](?:1(?:1(?:;[^\x07\x1b]*\x1b?)?)?)?|\[(?:\?[0-9;]*)?)?$`
pub fn is_start(text: &str) -> bool {
    if text.chars().count() >= MAX_LENGTH {
        return false;
    }
    let Some(rest) = text.strip_prefix('\x1b') else {
        return false;
    };
    if rest.is_empty() {
        return true;
    }
    if let Some(after_osc) = rest.strip_prefix(']') {
        if after_osc.is_empty() || after_osc == "1" || after_osc == "11" {
            return true;
        }
        if let Some(payload) = after_osc.strip_prefix("11;") {
            // Zero or more chars other than BEL / ESC, optionally followed by a
            // trailing ESC (the first byte of ST `ESC \`).
            let body = payload.strip_suffix('\x1b').unwrap_or(payload);
            return !body.bytes().any(|b| b == 0x07 || b == 0x1b);
        }
        return false;
    }
    if let Some(after_csi) = rest.strip_prefix('[') {
        if after_csi.is_empty() {
            return true;
        }
        if let Some(params) = after_csi.strip_prefix('?') {
            return params.bytes().all(|b| b.is_ascii_digit() || b == b';');
        }
        return false;
    }
    false
}

/// Returns `true` iff `text`, which is the start of a reply ([`is_start`]), has gone far
/// enough that it can be nothing else, so that the rest is sure to come.
///
/// Matches `LateReply.isSureStart()` in `src/flan-js/session-editor/private/LateReply.js`.
pub fn is_sure_start(text: &str) -> bool {
    text.starts_with("\x1b]11;") || text.starts_with("\x1b[?")
}

/// Returns the byte length of a complete OSC 11 or DA1 reply at the start of
/// `text` within the first [`MAX_LENGTH`] Unicode characters, or `0` if none.
///
/// Matches `LateReply.lengthAt()` in `src/flan-js/session-editor/private/LateReply.js`.
pub fn length_at(text: &str) -> usize {
    let prefix = take_max_chars(text, MAX_LENGTH);
    let Some(rest) = prefix.strip_prefix('\x1b') else {
        return 0;
    };

    // OSC 11: `ESC ] 1 1 ; [^\x07\x1b]* (BEL | ESC \)`.
    if let Some(payload) = rest.strip_prefix("]11;") {
        let bytes = payload.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                0x07 => {
                    // `ESC ] 1 1 ;` (5 bytes) + payload up to and including BEL.
                    return 5 + i + 1;
                }
                0x1b => {
                    if bytes.get(i + 1) == Some(&b'\\') {
                        return 5 + i + 2;
                    }
                    return 0;
                }
                _ => i += 1,
            }
        }
        return 0;
    }

    // DA1: `ESC [ ? [0-9;]* c`.
    if let Some(params) = rest.strip_prefix("[?") {
        let bytes = params.as_bytes();
        let mut i = 0;
        while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b';') {
            i += 1;
        }
        if bytes.get(i) == Some(&b'c') {
            // `ESC [ ?` (3 bytes) + params + `c`.
            return 3 + i + 1;
        }
    }

    0
}

/// Returns the prefix of `text` containing at most `max_chars` Unicode scalar
/// values.
fn take_max_chars(text: &str, max_chars: usize) -> &str {
    match text.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => &text[..byte_idx],
        None => text,
    }
}
