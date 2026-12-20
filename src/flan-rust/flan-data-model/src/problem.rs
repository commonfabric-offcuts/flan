//! System problems and runtime errors raised by data-model operations.
//!
//! Each error carries a structured [`Problem`] whose tag is
//! `core.problem.<Name>@1`, from which its rendered message, pickle payload,
//! and whether it ends the run are derived (matching `core:errors`'s
//! `messageOf()` and `docs/manual/flan/errors.md`).

use std::collections::BTreeMap;
use std::fmt;

use flan_util::{Span, Wtf8String, format_span_location};

use crate::record::FabricRecord;
use crate::value::Value;

/// Maximum length of a `symbol` (or record key), in Unicode code points.
pub const MAX_SYMBOL_LENGTH: usize = 1024;

/// Maximum nesting depth for value equality and ordering traversals.
pub const MAX_COMPARE_DEPTH: usize = 512;

/// A structured system problem (`core.problem.<Name>@1`) raised by the data
/// model.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Problem {
    /// A `symbol` or record key exceeded [`MAX_SYMBOL_LENGTH`] code points.
    SymbolTooLong {
        /// The maximum permitted code-point length.
        max: usize,
    },
    /// An intra-type comparison was given values of two different classes.
    ComparedClassesDiffer {
        /// The left value's class name.
        first_class_name: &'static str,
        /// The right value's class name.
        second_class_name: &'static str,
    },
    /// An intra-type comparison was given two `quant` values of different
    /// units.
    ComparedUnitsDiffer {
        /// The left quant's unit.
        first: Wtf8String,
        /// The right quant's unit.
        second: Wtf8String,
    },
    /// Comparing two values exceeded [`MAX_COMPARE_DEPTH`] levels of nesting.
    ComparedTooDeep {
        /// The maximum permitted nesting depth.
        max: usize,
    },
    /// Writing a value exceeded the format's maximum nesting depth.
    WrittenTooDeep {
        /// The maximum permitted nesting depth.
        max: usize,
    },
    /// A pickle or hash tag cannot be written in `format_name`.
    TagNotWritable {
        /// Format name (e.g., `"fval1"`).
        format_name: &'static str,
        /// Tag kind (`"pickle"` or `"hash"`).
        kind: &'static str,
        /// The offending tag.
        tag: Wtf8String,
    },
    /// A quant unit cannot be written in `format_name`.
    QuantUnitNotWritable {
        /// Format name (e.g., `"fval1"`).
        format_name: &'static str,
        /// The offending quant unit.
        unit: Wtf8String,
    },
    /// Input text was not well-formed in a data format.
    NotWellFormed {
        /// Optional format name (`"fval1"`, etc.).
        format_name: Option<&'static str>,
        /// Syntax error message without location prefix.
        message: String,
        /// Optional source path.
        path: Option<String>,
        /// Optional 1-based line number.
        line: Option<usize>,
        /// Optional 1-based column number.
        column: Option<usize>,
    },
}

impl Problem {
    /// Returns the problem's catalog name (the `<Name>` in
    /// `core.problem.<Name>@1`).
    pub const fn name(&self) -> &'static str {
        match self {
            Self::SymbolTooLong { .. } => "SymbolTooLong",
            Self::ComparedClassesDiffer { .. } => "ComparedClassesDiffer",
            Self::ComparedUnitsDiffer { .. } => "ComparedUnitsDiffer",
            Self::ComparedTooDeep { .. } => "ComparedTooDeep",
            Self::WrittenTooDeep { .. } => "WrittenTooDeep",
            Self::TagNotWritable { .. } => "TagNotWritable",
            Self::QuantUnitNotWritable { .. } => "QuantUnitNotWritable",
            Self::NotWellFormed { .. } => "NotWellFormed",
        }
    }

    /// Returns the problem's full pickle type tag (`core.problem.<Name>@1`).
    pub fn tag(&self) -> String {
        format!("core.problem.{}@1", self.name())
    }

    /// Returns whether this problem ends the run (cannot be caught by `try`).
    pub const fn ends_run(&self) -> bool {
        matches!(
            self,
            Self::ComparedTooDeep { .. } | Self::WrittenTooDeep { .. }
        )
    }

    /// Renders the problem's catalog message from its facts.
    pub fn message(&self) -> String {
        match self {
            Self::SymbolTooLong { max } => {
                format!("`symbol` too long: more than {max} code points.")
            }
            Self::ComparedClassesDiffer {
                first_class_name,
                second_class_name,
            } => format!(
                "Cannot compare a value of class `{first_class_name}` with one of class `{second_class_name}`."
            ),
            Self::ComparedUnitsDiffer { first, second } => format!(
                "Cannot compare quants of different units: `{}`, `{}`.",
                first.to_string_lossy(),
                second.to_string_lossy()
            ),
            Self::ComparedTooDeep { max } => {
                format!("Cannot compare the values: nesting too deep: more than {max} levels.")
            }
            Self::WrittenTooDeep { max } => {
                format!("Cannot write the value: nesting too deep: more than {max} levels.")
            }
            Self::TagNotWritable {
                format_name,
                kind,
                tag,
            } => format!(
                "Cannot write the {kind} tag `{}` as {}.",
                tag.to_string_lossy(),
                format_name.to_ascii_uppercase()
            ),
            Self::QuantUnitNotWritable { format_name, unit } => format!(
                "Cannot write the quant unit `{}` as {}.",
                unit.to_string_lossy(),
                format_name.to_ascii_uppercase()
            ),
            Self::NotWellFormed {
                message,
                path,
                line,
                column,
                ..
            } => match (path, line, column) {
                (Some(p), Some(l), Some(c)) => format!("{p}:{l}:{c}: {message}"),
                (None, Some(l), Some(c)) => format!("{l}:{c}: {message}"),
                _ => message.clone(),
            },
        }
    }

    /// Converts this problem into its canonical `#core.problem.<Name>@1 { ... }`
    /// [`Value::Pickle`].
    pub fn to_pickle(&self) -> Value {
        let mut fields = BTreeMap::new();
        match self {
            Self::SymbolTooLong { max }
            | Self::ComparedTooDeep { max }
            | Self::WrittenTooDeep { max } => {
                fields.insert(Wtf8String::from("max"), Value::int(*max));
            }
            Self::ComparedClassesDiffer {
                first_class_name,
                second_class_name,
            } => {
                fields.insert(
                    Wtf8String::from("firstClassName"),
                    Value::Symbol(Wtf8String::from(*first_class_name)),
                );
                fields.insert(
                    Wtf8String::from("secondClassName"),
                    Value::Symbol(Wtf8String::from(*second_class_name)),
                );
            }
            Self::ComparedUnitsDiffer { first, second } => {
                fields.insert(Wtf8String::from("first"), Value::Symbol(first.clone()));
                fields.insert(Wtf8String::from("second"), Value::Symbol(second.clone()));
            }
            Self::TagNotWritable {
                format_name,
                kind,
                tag,
            } => {
                fields.insert(
                    Wtf8String::from("formatName"),
                    Value::Symbol(Wtf8String::from(*format_name)),
                );
                fields.insert(
                    Wtf8String::from("kind"),
                    Value::Symbol(Wtf8String::from(*kind)),
                );
                fields.insert(Wtf8String::from("tag"), Value::Symbol(tag.clone()));
            }
            Self::QuantUnitNotWritable { format_name, unit } => {
                fields.insert(
                    Wtf8String::from("formatName"),
                    Value::Symbol(Wtf8String::from(*format_name)),
                );
                fields.insert(Wtf8String::from("unit"), Value::Symbol(unit.clone()));
            }
            Self::NotWellFormed {
                format_name,
                message,
                path,
                line,
                column,
            } => {
                if let Some(fmt) = format_name {
                    fields.insert(
                        Wtf8String::from("formatName"),
                        Value::Symbol(Wtf8String::from(*fmt)),
                    );
                }
                fields.insert(
                    Wtf8String::from("message"),
                    Value::String(Wtf8String::from(message.as_str())),
                );
                if let Some(p) = path {
                    fields.insert(
                        Wtf8String::from("path"),
                        Value::String(Wtf8String::from(p.as_str())),
                    );
                }
                if let Some(l) = line {
                    fields.insert(Wtf8String::from("line"), Value::int(*l));
                }
                if let Some(c) = column {
                    fields.insert(Wtf8String::from("column"), Value::int(*c));
                }
            }
        }
        let payload = FabricRecord::from_map(fields)
            .expect("problem payload keys are short ASCII identifiers");
        Value::pickle(self.tag(), Value::Record(payload))
            .expect("problem type tag is a short ASCII type tag")
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct RuntimeErrorInner {
    problem: Problem,
    span: Option<Span>,
}

/// A runtime error carrying a structured [`Problem`] and an optional source
/// [`Span`].
///
/// The payload is boxed so `Result<T, RuntimeError>` stays pointer-sized on
/// the stack.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuntimeError {
    inner: Box<RuntimeErrorInner>,
}

impl RuntimeError {
    /// Creates a runtime error from `problem` with no span.
    pub fn new(problem: Problem) -> Self {
        Self {
            inner: Box::new(RuntimeErrorInner {
                problem,
                span: None,
            }),
        }
    }

    /// Creates a `SymbolTooLong` error for [`MAX_SYMBOL_LENGTH`].
    pub fn symbol_too_long() -> Self {
        Self::new(Problem::SymbolTooLong {
            max: MAX_SYMBOL_LENGTH,
        })
    }

    /// Attaches `span` if this error does not already carry one.
    pub fn with_span(mut self, span: Span) -> Self {
        if self.inner.span.is_none() {
            self.inner.span = Some(span);
        }
        self
    }

    /// Returns the underlying [`Problem`].
    pub fn problem(&self) -> &Problem {
        &self.inner.problem
    }

    /// Returns the optional source [`Span`].
    pub fn span(&self) -> Option<&Span> {
        self.inner.span.as_ref()
    }

    /// Returns whether this error ends the run.
    pub fn ends_run(&self) -> bool {
        self.inner.problem.ends_run()
    }

    /// Returns the error's message without any location prefix.
    pub fn message(&self) -> String {
        self.inner.problem.message()
    }

    /// Formats the error with its span resolved against `text` (or
    /// `<path>@<start>+<length>` when `text` is `None`).
    pub fn format_with_source(&self, text: Option<&str>, default_path: Option<&str>) -> String {
        let msg = self.inner.problem.message();
        match &self.inner.span {
            Some(span) => match format_span_location(text, default_path, span) {
                Some(loc) if !loc.is_empty() => format!("{loc}: {msg}"),
                _ => msg,
            },
            None => msg,
        }
    }
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.format_with_source(None, None))
    }
}

impl std::error::Error for RuntimeError {}

#[cfg(test)]
mod tests {
    use flan_util::{Span, Wtf8String};

    use super::{MAX_COMPARE_DEPTH, MAX_SYMBOL_LENGTH, Problem, RuntimeError};
    use crate::value::Value;

    #[test]
    fn renders_problem_messages_and_pickles() {
        let classes = Problem::ComparedClassesDiffer {
            first_class_name: "Int",
            second_class_name: "Float",
        };
        assert_eq!(classes.tag(), "core.problem.ComparedClassesDiffer@1");
        assert!(!classes.ends_run());
        assert_eq!(
            classes.message(),
            "Cannot compare a value of class `Int` with one of class `Float`."
        );
        assert!(matches!(classes.to_pickle(), Value::Pickle(_)));

        let units = Problem::ComparedUnitsDiffer {
            first: Wtf8String::from("m"),
            second: Wtf8String::from("s"),
        };
        assert_eq!(
            units.message(),
            "Cannot compare quants of different units: `m`, `s`."
        );

        let sym = Problem::SymbolTooLong {
            max: MAX_SYMBOL_LENGTH,
        };
        assert!(!sym.ends_run());
        assert_eq!(
            sym.message(),
            "`symbol` too long: more than 1024 code points."
        );

        let deep = Problem::ComparedTooDeep {
            max: MAX_COMPARE_DEPTH,
        };
        assert!(deep.ends_run());
        assert_eq!(
            deep.message(),
            "Cannot compare the values: nesting too deep: more than 512 levels."
        );

        let err = RuntimeError::new(classes).with_span(Span::new(0, 6));
        assert_eq!(
            err.format_with_source(Some("1 == 1.0"), Some("program")),
            "program:1:1-6: Cannot compare a value of class `Int` with one of class `Float`."
        );
    }
}
