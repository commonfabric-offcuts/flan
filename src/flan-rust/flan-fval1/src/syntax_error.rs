//! Syntax error and location types for FVAL1 and Flan parsers.

use std::fmt;

use flan_data_model::{Problem, RuntimeError};
use flan_util::Wtf8String;
use num_bigint::BigInt;

/// Maximum nesting depth accepted by the FVAL1 reader and writer.
pub const MAX_DEPTH: usize = 512;

/// Source location attached to a [`SyntaxError`].
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SyntaxLocation {
    /// Optional source path (e.g., `"stdin"`, `"program"`, or a file path).
    pub path: Option<String>,
    /// Optional 1-based line number.
    pub line: Option<usize>,
    /// Optional 1-based column number (in Unicode code points).
    pub column: Option<usize>,
}

impl SyntaxLocation {
    /// Creates a location with a 1-based line and column and no path.
    pub const fn at(line: usize, column: usize) -> Self {
        Self {
            path: None,
            line: Some(line),
            column: Some(column),
        }
    }

    /// Creates a location with a source path and 1-based line and column.
    pub fn with_path(path: impl Into<String>, line: usize, column: usize) -> Self {
        Self {
            path: Some(path.into()),
            line: Some(line),
            column: Some(column),
        }
    }
}

impl fmt::Display for SyntaxLocation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (&self.path, self.line, self.column) {
            (Some(p), Some(l), Some(c)) => write!(f, "{p}:{l}:{c}"),
            (None, Some(l), Some(c)) => write!(f, "{l}:{c}"),
            (Some(p), _, _) => f.write_str(p),
            (None, _, _) => Ok(()),
        }
    }
}

/// Error reported when input text is not well-formed.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SyntaxError {
    /// Error message without any location prefix.
    pub message: String,
    /// Where the syntax error occurred.
    pub location: SyntaxLocation,
    /// Whether this error exceeds an implementation limit and ends the run.
    pub ends_run: bool,
}

impl SyntaxError {
    /// Creates a syntax error at `location`.
    pub fn new(message: impl Into<String>, location: SyntaxLocation) -> Self {
        Self {
            message: message.into(),
            location,
            ends_run: false,
        }
    }

    /// Creates a syntax error past an implementation limit (which ends the
    /// run).
    pub fn past_limit(message: impl Into<String>, location: SyntaxLocation) -> Self {
        Self {
            message: message.into(),
            location,
            ends_run: true,
        }
    }

    /// Converts this syntax error into a [`RuntimeError`] carrying
    /// `core.problem.NotWellFormed@1`, preserving `ends_run` for errors past
    /// implementation limits.
    pub fn into_runtime_error(&self, format_name: Option<&'static str>) -> RuntimeError {
        let err = RuntimeError::new(Problem::NotWellFormed {
            format_name: format_name.map(Wtf8String::from),
            message: Wtf8String::from(self.message.as_str()),
            path: self.location.path.as_deref().map(Wtf8String::from),
            line: self.location.line.map(BigInt::from),
            column: self.location.column.map(BigInt::from),
        });
        if self.ends_run { err.ending_run() } else { err }
    }
}

impl fmt::Display for SyntaxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let loc = self.location.to_string();
        if loc.is_empty() {
            f.write_str(&self.message)
        } else {
            write!(f, "{loc}: {}", self.message)
        }
    }
}

impl std::error::Error for SyntaxError {}
