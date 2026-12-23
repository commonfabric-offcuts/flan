//! Names given by the system to text sources that have no path of their own.
//!
//! Each name is wrapped in parentheses so it cannot be mistaken for a
//! user-supplied path (matching `SourceName` in `src/flan-js/error/export/SourceName.js`).

/// The program given on a command line (`--eval`).
pub const SOURCE_PROGRAM: &str = "(program)";

/// The prelude given to a parse of a program.
pub const SOURCE_PRELUDE: &str = "(prelude)";

/// Standard input as a text source. (The stream object itself is named `stdin`.)
pub const SOURCE_STDIN: &str = "(stdin)";

/// Text passed to `.parse()` with no `path` option.
pub const SOURCE_TEXT: &str = "(text)";

/// Returns the source name of interactive session entry `number` (1-based),
/// e.g. `"(entry #5)"`.
pub fn source_entry(number: usize) -> String {
    debug_assert!(number >= 1, "session entry numbers are 1-based");
    format!("(entry #{number})")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_name_constants_and_entries_match_spec() {
        assert_eq!(SOURCE_PROGRAM, "(program)");
        assert_eq!(SOURCE_PRELUDE, "(prelude)");
        assert_eq!(SOURCE_STDIN, "(stdin)");
        assert_eq!(SOURCE_TEXT, "(text)");
        assert_eq!(source_entry(1), "(entry #1)");
        assert_eq!(source_entry(5), "(entry #5)");
    }
}
