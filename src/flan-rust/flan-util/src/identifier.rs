//! Predicates and limits for identifiers, minimal whole numbers, tags, type
//! tags, and unquoted record keys, as `docs/flan/values.md` ("Common
//! definitions") defines them.
//!
//! * **Identifier:** 1 to [`MAX_IDENTIFIER_LENGTH`] (100) ASCII letters,
//!   digits, and `_`, beginning with a letter or `_`.
//! * **Minimal whole number:** `"0"` or a non-zero decimal digit followed by
//!   decimal digits (`[1-9][0-9]*`).
//! * **Version:** a decimal integer of at least 1 with no leading zero and at
//!   most [`MAX_VERSION_DIGITS`] (10) digits.
//! * **Unquoted form:** 1 to [`MAX_TAG_COMPONENTS`] (10) dot-separated
//!   identifiers, optionally followed by `@<version>`.
//! * **Tag:** an unquoted form whose version is optional on a single component
//!   and required whenever there are prefixes (`fid1`, `Bytes@1`,
//!   `a.b.Widget@2`, but not `com.example.Draft`).
//! * **Type tag:** an unquoted form that always carries a version (`Bytes@1`,
//!   `a.b.Widget@2`, but not `fid1`).
//! * **Unquoted pickle tag (Flan / `debug`):** an unquoted form that has a
//!   version or at least two components (`Tag@1`, `com.example.Draft`, but not
//!   a single unversioned identifier `widget`).
//! * **Unquoted record key:** a tag or a minimal whole number.

/// The most characters an identifier may have.
pub const MAX_IDENTIFIER_LENGTH: usize = 100;

/// The most components a tag (or unquoted form) may have, prefixes and name
/// counted together.
pub const MAX_TAG_COMPONENTS: usize = 10;

/// The most digits a tag version may have.
pub const MAX_VERSION_DIGITS: usize = 10;

/// Reserved words (`ReservedWords.WORDS`).
pub const RESERVED_WORDS: &[&str] = &[
    "true",
    "false",
    "null",
    "undefined",
    "infinity",
    "nan",
    "void",
    "hole",
    "delete",
    "project",
    "import",
    "export",
    "module",
    "unused",
    "const",
    "let",
    "if",
    "else",
    "block",
    "breaker",
    "while",
    "break",
    "continue",
    "fn",
    "return",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "class",
    "final",
    "public",
    "static",
    "this",
    "extends",
    "super",
    "as",
    "instanceof",
];

/// Returns `true` if `word` is a reserved word (`ReservedWords.has`).
pub fn is_reserved_word(word: &str) -> bool {
    RESERVED_WORDS.contains(&word)
}

/// Indicates whether the given string is an identifier.
pub fn is_identifier(s: &str) -> bool {
    is_identifier_bytes(s.as_bytes())
}

/// Indicates whether the given string is a minimal whole number (`"0"` or
/// `[1-9][0-9]*`).
pub fn is_minimal_whole_number(s: &str) -> bool {
    let bytes = s.as_bytes();
    match bytes {
        [] => false,
        [b'0'] => true,
        [first, rest @ ..] => (b'1'..=b'9').contains(first) && rest.iter().all(u8::is_ascii_digit),
    }
}

/// Indicates whether the given string is in the interchange **tag** syntax:
/// a single component with an optional version, or prefixed components with a
/// required version.
pub fn is_tag(s: &str) -> bool {
    match scan_unquoted(s.as_bytes()) {
        Some(shape) => shape.components == 1 || shape.has_version,
        None => false,
    }
}

/// Indicates whether the given string is in the interchange **type tag**
/// syntax: 1 to [`MAX_TAG_COMPONENTS`] components with a required version.
pub fn is_type_tag(s: &str) -> bool {
    match scan_unquoted(s.as_bytes()) {
        Some(shape) => shape.has_version,
        None => false,
    }
}

/// Indicates whether the given string is in the broader **unquoted form**
/// (`<ident>(.<ident>)*(@<version>)?`, within the tag limits), as accepted for
/// unquoted symbols and unquoted Flan hash tags.
pub fn is_unquoted_tag(s: &str) -> bool {
    scan_unquoted(s.as_bytes()).is_some()
}

/// Indicates whether the given string may be written unquoted as a pickle tag in
/// Flan and in the `debug` output form: in the unquoted form, with either a
/// version or at least two components.
pub fn is_unquoted_pickle_tag(s: &str) -> bool {
    match scan_unquoted(s.as_bytes()) {
        Some(shape) => shape.has_version || shape.components > 1,
        None => false,
    }
}

/// Indicates whether the given string may be written unquoted as a record key:
/// a tag or a minimal whole number.
pub fn is_unquoted_key(s: &str) -> bool {
    is_tag(s) || is_minimal_whole_number(s)
}

/// Parsed structural shape of a string in the unquoted tag form.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct UnquotedShape {
    components: usize,
    has_version: bool,
}

/// Checks whether a byte slice is a valid identifier (`1..=100` bytes).
#[inline]
fn is_identifier_bytes(bytes: &[u8]) -> bool {
    (1..=MAX_IDENTIFIER_LENGTH).contains(&bytes.len())
        && is_ident_start(bytes[0])
        && bytes[1..].iter().all(|&b| is_ident_continue(b))
}

#[inline]
const fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

#[inline]
const fn is_ident_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Checks whether a byte slice is a valid tag version (`[1-9][0-9]{0,9}`).
#[inline]
fn is_version_bytes(bytes: &[u8]) -> bool {
    (1..=MAX_VERSION_DIGITS).contains(&bytes.len())
        && (b'1'..=b'9').contains(&bytes[0])
        && bytes[1..].iter().all(u8::is_ascii_digit)
}

/// Scans `bytes` against the bounded unquoted form in one pass.
fn scan_unquoted(bytes: &[u8]) -> Option<UnquotedShape> {
    if bytes.is_empty() {
        return None;
    }

    let (name_part, has_version) = match bytes.iter().position(|&b| b == b'@') {
        Some(at) => {
            if !is_version_bytes(&bytes[at + 1..]) {
                return None;
            }
            (&bytes[..at], true)
        }
        None => (bytes, false),
    };

    if name_part.is_empty() {
        return None;
    }

    let mut components = 0usize;
    for part in name_part.split(|&b| b == b'.') {
        components += 1;
        if components > MAX_TAG_COMPONENTS || !is_identifier_bytes(part) {
            return None;
        }
    }

    Some(UnquotedShape {
        components,
        has_version,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        MAX_IDENTIFIER_LENGTH, MAX_TAG_COMPONENTS, MAX_VERSION_DIGITS, is_identifier,
        is_minimal_whole_number, is_tag, is_type_tag, is_unquoted_key, is_unquoted_pickle_tag,
        is_unquoted_tag,
    };

    #[test]
    fn constants_match_manual() {
        assert_eq!(MAX_IDENTIFIER_LENGTH, 100);
        assert_eq!(MAX_TAG_COMPONENTS, 10);
        assert_eq!(MAX_VERSION_DIGITS, 10);
    }

    #[test]
    fn accepts_identifiers() {
        for s in [
            "a",
            "Z",
            "a1",
            "Florp99x",
            "a_b",
            "_",
            "__",
            "_a",
            "_1",
            "a_",
            "a__b",
            &"a".repeat(100),
            &format!("a{}", "_".repeat(99)),
        ] {
            assert!(is_identifier(s), "{s:?}");
        }
    }

    #[test]
    fn rejects_non_identifiers() {
        for s in [
            "",
            "1",
            "1a",
            "1_",
            "a-b",
            "a$b",
            "a b",
            "é",
            &"a".repeat(101),
            &format!("a{}", "_".repeat(100)),
            &"a".repeat(300),
        ] {
            assert!(!is_identifier(s), "{s:?}");
        }
    }

    #[test]
    fn checks_minimal_whole_numbers() {
        for ok in ["0", "1", "10", "42", "99999999999999999999"] {
            assert!(is_minimal_whole_number(ok), "{ok:?}");
        }
        for bad in ["", "00", "01", "-1", "+1", "1_0", "1.0", "a"] {
            assert!(!is_minimal_whole_number(bad), "{bad:?}");
        }
    }

    #[test]
    fn checks_tag_and_type_tag_syntaxes() {
        assert!(is_tag("fid1"));
        assert!(is_tag("Bytes@1"));
        assert!(is_tag("a.b.Widget@2"));
        assert!(!is_tag("com.example.Draft"));
        assert!(!is_tag("Bytes@0"));
        assert!(!is_tag("Bytes@01"));
        assert!(!is_tag("Bytes@"));
        assert!(!is_tag("@1"));
        assert!(!is_tag("a..b@1"));
        assert!(!is_tag(".a@1"));
        assert!(!is_tag("a.@1"));
        assert!(!is_tag("a@1@2"));

        assert!(!is_type_tag("fid1"));
        assert!(is_type_tag("Bytes@1"));
        assert!(is_type_tag("quote@1"));
        assert!(is_type_tag("a.b.Widget@2"));
        assert!(!is_type_tag("com.example.Draft"));
    }

    #[test]
    fn checks_unquoted_variants_and_keys() {
        assert!(is_unquoted_tag("fid1"));
        assert!(is_unquoted_tag("com.example.Draft"));
        assert!(is_unquoted_tag("a.b.Widget@2"));

        assert!(!is_unquoted_pickle_tag("widget"));
        assert!(is_unquoted_pickle_tag("Bytes@1"));
        assert!(is_unquoted_pickle_tag("com.example.Draft"));
        assert!(is_unquoted_pickle_tag("a.b.Widget@2"));

        assert!(is_unquoted_key("a"));
        assert!(is_unquoted_key("Tag@1"));
        assert!(is_unquoted_key("a.b.Thing@2"));
        assert!(is_unquoted_key("0"));
        assert!(is_unquoted_key("10"));
        assert!(!is_unquoted_key("a.b"));
        assert!(!is_unquoted_key("01"));
        assert!(!is_unquoted_key("-1"));
        assert!(!is_unquoted_key("a-b"));
    }

    #[test]
    fn enforces_component_length_and_version_limits() {
        let ten_parts = ["a"; 10].join(".");
        let eleven_parts = ["a"; 11].join(".");
        assert!(is_type_tag(&format!("{ten_parts}@1")));
        assert!(!is_type_tag(&format!("{eleven_parts}@1")));

        let max_ident = "x".repeat(100);
        let too_long_ident = "x".repeat(101);
        assert!(is_type_tag(&format!("{max_ident}@1")));
        assert!(!is_type_tag(&format!("{too_long_ident}@1")));

        let max_ver = "9".repeat(10);
        let too_long_ver = "9".repeat(11);
        assert!(is_type_tag(&format!("Tag@{max_ver}")));
        assert!(!is_type_tag(&format!("Tag@{too_long_ver}")));
    }
}
