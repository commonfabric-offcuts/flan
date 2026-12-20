//! Format limits and structured error types shared across the Rust Flan
//! workspace.

use std::fmt;

use crate::location::{Span, format_span_location};

/// Implementation limits on interchange format parsing and value traversals.
pub struct FormatLimits;

impl FormatLimits {
    /// The maximum nesting depth accepted by interchange format readers and
    /// value equality/ordering traversals.
    pub const MAX_DEPTH: usize = 512;
}

/// Location attached to a [`SyntaxError`]: optional source path, optional
/// 1-based line and column, and optional 0-based index of the value in a
/// series.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SyntaxLocation {
    /// Source path (e.g., `"stdin"`, `"program"`, or a file path).
    pub path: Option<String>,
    /// 1-based line number.
    pub line: Option<usize>,
    /// 1-based column number.
    pub column: Option<usize>,
    /// 0-based value index when reading a series.
    pub value_index: Option<usize>,
}

impl SyntaxLocation {
    /// Creates a location with a 1-based line and column and no path.
    pub const fn at(line: usize, column: usize) -> Self {
        Self {
            path: None,
            line: Some(line),
            column: Some(column),
            value_index: None,
        }
    }

    /// Creates a location with a path and 1-based line and column.
    pub fn with_path(path: impl Into<String>, line: usize, column: usize) -> Self {
        Self {
            path: Some(path.into()),
            line: Some(line),
            column: Some(column),
            value_index: None,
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

/// Error reported when input text (a value, series of values, or Flan program)
/// is not well-formed.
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

    /// Attaches a source path if this error does not already have one.
    pub fn with_default_path(mut self, path: impl Into<String>) -> Self {
        if self.location.path.is_none() {
            self.location.path = Some(path.into());
        }
        self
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

/// Error reported while evaluating a Flan program or formatting a value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuntimeError {
    /// Error message without any location prefix.
    pub message: String,
    /// Optional source span where the error arose.
    pub span: Option<Span>,
    /// Optional catalog problem tag (e.g., `"core.problem.EngineFailure@1"`).
    pub problem_tag: Option<&'static str>,
    /// Whether this error ends the vat/run (as opposed to an ordinary catchable
    /// runtime error).
    pub ends_run: bool,
}

impl RuntimeError {
    /// Creates an ordinary runtime error with no span.
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            span: None,
            problem_tag: None,
            ends_run: false,
        }
    }

    /// Creates a runtime error with a catalog problem tag.
    pub fn with_problem(message: impl Into<String>, problem_tag: &'static str) -> Self {
        Self {
            message: message.into(),
            span: None,
            problem_tag: Some(problem_tag),
            ends_run: false,
        }
    }

    /// Creates an `EngineFailure` error (such as evaluation depth overflow),
    /// which ends the run and carries no source location.
    pub fn engine_failure(detail: impl Into<String>) -> Self {
        Self {
            message: format!("The engine failed: {}", detail.into()),
            span: None,
            problem_tag: Some("core.problem.EngineFailure@1"),
            ends_run: true,
        }
    }

    /// Attaches a source span to this error if it does not already carry one.
    pub fn with_span(mut self, span: Span) -> Self {
        if self.span.is_none() {
            self.span = Some(span);
        }
        self
    }

    /// Formats the error with line/column location resolved against `text`, or
    /// `<path>@<start>+<length>` when `text` is `None`.
    pub fn format_with_source(&self, text: Option<&str>, default_path: Option<&str>) -> String {
        if self.ends_run && self.problem_tag == Some("core.problem.EngineFailure@1") {
            return self.message.clone();
        }
        match &self.span {
            Some(span) => match format_span_location(text, default_path, span) {
                Some(loc) if !loc.is_empty() => format!("{loc}: {}", self.message),
                _ => self.message.clone(),
            },
            None => self.message.clone(),
        }
    }
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.format_with_source(None, None))
    }
}

impl std::error::Error for RuntimeError {}

/// Top-level error enum covering syntax, runtime, usage, and I/O errors.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FlanError {
    /// A syntax error while parsing a value or program.
    Syntax(SyntaxError),
    /// A runtime or formatting error.
    Runtime(RuntimeError),
    /// A CLI usage error.
    Usage(String),
    /// A host I/O error.
    Io(String),
}

impl From<SyntaxError> for FlanError {
    fn from(err: SyntaxError) -> Self {
        Self::Syntax(err)
    }
}

impl From<RuntimeError> for FlanError {
    fn from(err: RuntimeError) -> Self {
        Self::Runtime(err)
    }
}

impl fmt::Display for FlanError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Syntax(err) => err.fmt(f),
            Self::Runtime(err) => err.fmt(f),
            Self::Usage(msg) | Self::Io(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for FlanError {}

#[cfg(test)]
mod tests {
    use super::{FormatLimits, RuntimeError, SyntaxError, SyntaxLocation};
    use crate::location::Span;

    #[test]
    fn format_limits_match_manual() {
        assert_eq!(FormatLimits::MAX_DEPTH, 512);
    }

    #[test]
    fn formats_syntax_error_with_and_without_path() {
        let bare = SyntaxError::new("Expected a value.", SyntaxLocation::at(2, 5));
        assert_eq!(bare.to_string(), "2:5: Expected a value.");

        let with_path = bare.with_default_path("stdin");
        assert_eq!(with_path.to_string(), "stdin:2:5: Expected a value.");

        let unlocated = SyntaxError::new("Bad input.", SyntaxLocation::default());
        assert_eq!(unlocated.to_string(), "Bad input.");
    }

    #[test]
    fn formats_runtime_error_with_span_and_engine_failure() {
        let err = RuntimeError::new("Index must be an `Int`; got a value of class `Symbol`.")
            .with_span(Span::new(0, 10));
        assert_eq!(
            err.format_with_source(Some("[1, 2][@x]"), Some("program")),
            "program:1:1-10: Index must be an `Int`; got a value of class `Symbol`."
        );
        assert_eq!(
            err.format_with_source(None, Some("program")),
            "program@0+10: Index must be an `Int`; got a value of class `Symbol`."
        );

        let engine = RuntimeError::engine_failure("the stack overflowed.");
        assert!(engine.ends_run);
        assert_eq!(
            engine.format_with_source(Some("x"), Some("program")),
            "The engine failed: the stack overflowed."
        );
    }
}
