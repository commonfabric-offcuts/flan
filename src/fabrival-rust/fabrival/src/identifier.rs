//! "Identifiers," as the manual's data model chapter defines them: a non-empty
//! sequence of ASCII letters, digits, and `_`, of length up to [`MAX_LENGTH`],
//! which starts with a letter or `_`.

/// The most characters an identifier may have.
pub const MAX_LENGTH: usize = 100;

/// Indicates whether the given string is an identifier.
pub fn is_identifier(s: &str) -> bool {
    let bytes = s.as_bytes();

    (1..=MAX_LENGTH).contains(&bytes.len())
        && (bytes[0].is_ascii_alphabetic() || (bytes[0] == b'_'))
        && bytes
            .iter()
            .all(|&b| b.is_ascii_alphanumeric() || (b == b'_'))
}

#[cfg(test)]
mod tests {
    use super::{MAX_LENGTH, is_identifier};

    #[test]
    fn has_a_limit_of_100() {
        assert_eq!(MAX_LENGTH, 100);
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
}
