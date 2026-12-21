//! System problems and runtime errors raised by data-model and format
//! operations.
//!
//! Problem names, payload fields, message templates, and `ends_run` /
//! `self_located` flags follow the JavaScript reference's `ProblemCatalog`
//! (`src/flan-js/error/export/ProblemCatalog.js`) and `ProblemDocs`
//! (`src/flan-js/error/export/ProblemDocs.js`).
//!
//! Each catalog problem is declared once in `define_problems!` with its name
//! (`core.problem.<Name>@1`), whether it ends the run, whether its message
//! carries its own location, its payload fields, and its WTF-8 message
//! template. Message rendering always reads from the problem's
//! [`FabricPickle`] payload via [`render_problem_message`], so a raised error's
//! message and `core:errors`'s `messageOf()` cannot disagree.

use std::collections::BTreeMap;
use std::fmt;

use flan_util::{Wtf8Buf, Wtf8String, content_of_wtf8, visible_of_wtf8};
use num_bigint::BigInt;

use crate::pickle::FabricPickle;
use crate::record::FabricRecord;
use crate::value::{FabricInt, FabricSymbol, Value};

/// Error returned when constructing a [`RuntimeError`] from a [`Problem`] whose
/// fields violate data-model or catalog constraints.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProblemError {
    /// A `symbol` field exceeded [`MAX_SYMBOL_LENGTH`] code points.
    SymbolTooLong,
    /// An `int` field exceeded [`MAX_INT_BITS`] magnitude bits.
    IntTooLarge,
    /// A required non-empty string field was empty.
    EmptyField(&'static str),
}

impl fmt::Display for ProblemError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SymbolTooLong => write!(
                f,
                "problem symbol field exceeds MAX_SYMBOL_LENGTH ({MAX_SYMBOL_LENGTH})"
            ),
            Self::IntTooLarge => {
                write!(f, "problem int field exceeds MAX_INT_BITS ({MAX_INT_BITS})")
            }
            Self::EmptyField(field) => write!(f, "problem field `{field}` must not be empty"),
        }
    }
}

impl std::error::Error for ProblemError {}

/// Maximum length of a `symbol` (or record key), in Unicode code points.
pub const MAX_SYMBOL_LENGTH: usize = 1024;

/// Maximum nesting depth for value equality and ordering traversals.
pub const MAX_COMPARE_DEPTH: usize = 512;

/// Maximum length of an `array`, holes included (`2^32 - 1`).
pub const MAX_ARRAY_LENGTH: usize = u32::MAX as usize;

/// Maximum bit length of an `int`'s magnitude (`2^19` bits).
pub const MAX_INT_BITS: u64 = 524_288;

const PROBLEM_TAG_PREFIX: &str = "core.problem.";
const PROBLEM_TAG_SUFFIX: &str = "@1";

struct CatalogEntry {
    name: &'static str,
    ends_run: bool,
    self_located: bool,
    render: fn(&FabricRecord, &mut Wtf8Buf) -> bool,
}

fn value_as_int(v: &Value) -> Option<&BigInt> {
    match v {
        Value::Int(n) => Some(n.as_bigint()),
        _ => None,
    }
}

fn value_as_symbol(v: &Value) -> Option<&Wtf8String> {
    match v {
        Value::Symbol(s) => Some(s.as_wtf8()),
        _ => None,
    }
}

fn value_as_string(v: &Value) -> Option<&Wtf8String> {
    match v {
        Value::String(s) => Some(s),
        _ => None,
    }
}

fn value_as_non_empty_string(v: &Value) -> Option<&Wtf8String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s),
        _ => None,
    }
}

fn value_as_non_empty_symbol(v: &Value) -> Option<&Wtf8String> {
    match v {
        Value::Symbol(s) if !s.as_wtf8().is_empty() => Some(s.as_wtf8()),
        _ => None,
    }
}

fn push_format_name(out: &mut Wtf8Buf, s: &Wtf8String) {
    let mut upper = Wtf8Buf::new();
    for cp in s.code_points() {
        if let Some(ch) = char::from_u32(cp) {
            upper.push_char(ch.to_ascii_uppercase());
        } else {
            let _ = upper.push_code_point(cp);
        }
    }
    out.push_str(&content_of_wtf8(&upper.into_string()));
}

macro_rules! field_owned_type {
    (Int) => {
        BigInt
    };
    (Symbol) => {
        Wtf8String
    };
    (String) => {
        Wtf8String
    };
    (NonEmptyString) => {
        Wtf8String
    };
    (NonEmptySymbol) => {
        Wtf8String
    };
    (Opt($inner:ident)) => {
        Option<field_owned_type!($inner)>
    };
}

macro_rules! field_borrowed_type {
    (Int, $lt:lifetime) => {
        &$lt BigInt
    };
    (Symbol, $lt:lifetime) => {
        &$lt Wtf8String
    };
    (String, $lt:lifetime) => {
        &$lt Wtf8String
    };
    (NonEmptyString, $lt:lifetime) => {
        &$lt Wtf8String
    };
    (NonEmptySymbol, $lt:lifetime) => {
        &$lt Wtf8String
    };
    (Opt($inner:ident), $lt:lifetime) => {
        Option<field_borrowed_type!($inner, $lt)>
    };
}

macro_rules! field_to_value {
    (Int, $key:expr, $val:expr) => {
        Value::Int(FabricInt::new($val).map_err(|_| ProblemError::IntTooLarge)?)
    };
    (Symbol, $key:expr, $val:expr) => {
        Value::Symbol(FabricSymbol::new($val).map_err(|_| ProblemError::SymbolTooLong)?)
    };
    (String, $key:expr, $val:expr) => {
        Value::String($val)
    };
    (NonEmptyString, $key:expr, $val:expr) => {{
        if $val.is_empty() {
            return Err(ProblemError::EmptyField($key));
        }
        Value::String($val)
    }};
    (NonEmptySymbol, $key:expr, $val:expr) => {{
        if $val.is_empty() {
            return Err(ProblemError::EmptyField($key));
        }
        Value::Symbol(FabricSymbol::new($val).map_err(|_| ProblemError::SymbolTooLong)?)
    }};
}

macro_rules! field_insert {
    (Opt($inner:ident), $fields:expr, $key:expr, $val:expr) => {
        if let Some(v) = $val {
            $fields.insert(Wtf8String::from($key), field_to_value!($inner, $key, v));
        }
    };
    ($kind:ident, $fields:expr, $key:expr, $val:expr) => {
        $fields.insert(Wtf8String::from($key), field_to_value!($kind, $key, $val));
    };
}

macro_rules! value_as {
    (Int, $v:expr) => {
        value_as_int($v)
    };
    (Symbol, $v:expr) => {
        value_as_symbol($v)
    };
    (String, $v:expr) => {
        value_as_string($v)
    };
    (NonEmptyString, $v:expr) => {
        value_as_non_empty_string($v)
    };
    (NonEmptySymbol, $v:expr) => {
        value_as_non_empty_symbol($v)
    };
}

macro_rules! field_extract {
    (Opt($inner:ident), $rec:expr, $key:expr) => {
        match $rec.get(&Wtf8String::from($key)) {
            None => Some(None),
            Some(v) => value_as!($inner, v).map(Some),
        }
    };
    ($kind:ident, $rec:expr, $key:expr) => {
        $rec.get(&Wtf8String::from($key))
            .and_then(|v| value_as!($kind, v))
    };
}

macro_rules! opt_flag {
    () => {
        false
    };
    ($val:expr) => {
        $val
    };
}

/// Declares the system problem catalog in one place, generating [`Problem`],
/// its pickle conversion, and the payload-driven [`CATALOG`] table.
macro_rules! define_problems {
    (
        $(
            $(#[$doc:meta])*
            $name:ident {
                $(ends_run: $ends_run:expr,)?
                $(self_located: $self_located:expr,)?
                fields: {
                    $(
                        $(#[$fdoc:meta])*
                        $field:ident : $kind:ident $(($inner:ident))? = $key:literal
                    ),* $(,)?
                },
                render: |$facts:ident, $out:ident| $body:block $(,)?
            }
        ),* $(,)?
    ) => {
        /// Typed builder for system problems (`core.problem.<Name>@1`) raised
        /// by the data model and formats.
        #[derive(Clone, Debug, Eq, PartialEq)]
        pub enum Problem {
            $(
                $(#[$doc])*
                $name {
                    $(
                        $(#[$fdoc])*
                        $field: field_owned_type!($kind $(($inner))?),
                    )*
                },
            )*
        }

        impl Problem {
            /// Converts this problem into its canonical
            /// `#core.problem.<Name>@1 { ... }` [`FabricPickle`], failing
            /// without panicking if any field exceeds data-model or catalog
            /// bounds.
            pub fn try_into_pickle(self) -> Result<FabricPickle, ProblemError> {
                match self {
                    $(
                        Self::$name { $($field),* } => {
                            #[allow(unused_mut)]
                            let mut fields = BTreeMap::new();
                            $(
                                field_insert!($kind $(($inner))?, fields, $key, $field);
                            )*
                            let payload = FabricRecord::from_map(fields)
                                .expect("problem payload keys are short ASCII identifiers");
                            Ok(FabricPickle::new(
                                concat!("core.problem.", stringify!($name), "@1"),
                                Value::Record(payload),
                            )
                            .expect("problem type tag is a short ASCII type tag"))
                        }
                    )*
                }
            }
        }

        const CATALOG: &[CatalogEntry] = &[
            $(
                CatalogEntry {
                    name: stringify!($name),
                    ends_run: opt_flag!($($ends_run)?),
                    self_located: opt_flag!($($self_located)?),
                    render: |rec: &FabricRecord, $out: &mut Wtf8Buf| -> bool {
                        struct Facts<'a> {
                            $(
                                $field: field_borrowed_type!($kind $(($inner))?, 'a),
                            )*
                            _marker: std::marker::PhantomData<&'a ()>,
                        }
                        $(
                            let Some($field) = field_extract!($kind $(($inner))?, rec, $key) else {
                                return false;
                            };
                        )*
                        let _ = rec;
                        let $facts = Facts {
                            $($field,)*
                            _marker: std::marker::PhantomData,
                        };
                        let _ = &$facts;
                        $body
                        true
                    },
                },
            )*
        ];
    };
}

// Catalog entries adapted from `src/flan-js/error/export/ProblemCatalog.js`
// and `src/flan-js/error/export/ProblemDocs.js`.
define_problems! {
    /// A `message` was constructed with an argument array containing a hole.
    ArgsHaveHole {
        fields: {
            /// Zero-based index of the first hole.
            index: Int = "index",
        },
        render: |f, out| {
            out.push_str("Arguments must not have holes; index ");
            out.push_str(&f.index.to_string());
            out.push_str(" is a hole.");
        },
    },

    /// An `array` would exceed [`MAX_ARRAY_LENGTH`] elements.
    ArrayTooLong {
        ends_run: true,
        fields: {
            /// The maximum permitted array length.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Array too long: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" elements.");
        },
    },

    /// An intra-type comparison was given values of two different classes.
    ComparedClassesDiffer {
        fields: {
            /// The left value's class name.
            first_class_name: Symbol = "firstClassName",
            /// The right value's class name.
            second_class_name: Symbol = "secondClassName",
        },
        render: |f, out| {
            out.push_str("Cannot compare a value of class `");
            out.push_str(&content_of_wtf8(f.first_class_name));
            out.push_str("` with one of class `");
            out.push_str(&content_of_wtf8(f.second_class_name));
            out.push_str("`.");
        },
    },

    /// Comparing two values exceeded [`MAX_COMPARE_DEPTH`] levels of nesting.
    ComparedTooDeep {
        ends_run: true,
        fields: {
            /// The maximum permitted nesting depth.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Cannot compare the values: nesting too deep: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" levels.");
        },
    },

    /// An intra-type comparison was given two `quant` values of different
    /// units.
    ComparedUnitsDiffer {
        fields: {
            /// The left quant's unit.
            first: Symbol = "first",
            /// The right quant's unit.
            second: Symbol = "second",
        },
        render: |f, out| {
            out.push_str("Cannot compare quants of different units: `");
            out.push_str(&content_of_wtf8(f.first));
            out.push_str("`, `");
            out.push_str(&content_of_wtf8(f.second));
            out.push_str("`.");
        },
    },

    /// An `int`'s magnitude exceeded [`MAX_INT_BITS`] bits.
    IntTooLarge {
        ends_run: true,
        fields: {
            /// The maximum permitted bit length.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("`int` too large: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" bits.");
        },
    },

    /// Input text was not well-formed in a data format.
    NotWellFormed {
        self_located: true,
        fields: {
            /// Optional format name (`"fval1"`, etc.).
            format_name: Opt(Symbol) = "formatName",
            /// Non-empty syntax error message without location prefix.
            message: NonEmptyString = "message",
            /// Optional source path.
            path: Opt(String) = "path",
            /// Optional 1-based line number.
            line: Opt(Int) = "line",
            /// Optional 1-based column number.
            column: Opt(Int) = "column",
        },
        render: |f, out| {
            let _ = f.format_name;
            if let Some(line) = f.line {
                let Some(column) = f.column else {
                    return false;
                };
                if let Some(path) = f.path {
                    out.push_str(&visible_of_wtf8(path));
                    out.push_str(":");
                }
                out.push_str(&line.to_string());
                out.push_str(":");
                out.push_str(&column.to_string());
                out.push_str(": ");
            }
            out.push_str(&visible_of_wtf8(f.message));
        },
    },

    /// A quant unit cannot be written in `format_name`.
    QuantUnitNotWritable {
        fields: {
            /// Non-empty format name (e.g., `"fval1"`).
            format_name: NonEmptySymbol = "formatName",
            /// The offending quant unit.
            unit: Symbol = "unit",
        },
        render: |f, out| {
            out.push_str("Cannot write the quant unit `");
            out.push_str(&content_of_wtf8(f.unit));
            out.push_str("` as ");
            push_format_name(out, f.format_name);
            out.push_str(".");
        },
    },

    /// Writing to an output stream failed (`StreamWriteFailed`).
    StreamWriteFailed {
        fields: {
            /// Output stream name (e.g. `stdout`, `stderr`, or a file path), if
            /// known.
            object_name: Opt(Symbol) = "objectName",
            /// Non-empty host error code or reason (e.g. `EBADF`, `ENOSPC`).
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot write to ");
            if let Some(name) = f.object_name {
                out.push_str("`");
                out.push_str(&content_of_wtf8(name));
                out.push_str("`");
            } else {
                out.push_str("an output stream");
            }
            out.push_str(": ");
            out.push_str(&visible_of_wtf8(f.why));
            out.push_str(".");
        },
    },

    /// A `symbol` or record key exceeded [`MAX_SYMBOL_LENGTH`] code points.
    SymbolTooLong {
        fields: {
            /// The maximum permitted code-point length.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("`symbol` too long: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" code points.");
        },
    },

    /// A pickle or hash tag cannot be written in `format_name`.
    TagNotWritable {
        fields: {
            /// Non-empty format name (e.g., `"fval1"`).
            format_name: NonEmptySymbol = "formatName",
            /// Non-empty tag kind (`"pickle"` or `"hash"`).
            kind: NonEmptySymbol = "kind",
            /// The offending tag.
            tag: Symbol = "tag",
        },
        render: |f, out| {
            out.push_str("Cannot write the ");
            out.push_str(&content_of_wtf8(f.kind));
            out.push_str(" tag `");
            out.push_str(&content_of_wtf8(f.tag));
            out.push_str("` as ");
            push_format_name(out, f.format_name);
            out.push_str(".");
        },
    },

    /// Writing a value exceeded the format's maximum nesting depth.
    WrittenTooDeep {
        ends_run: true,
        fields: {
            /// The maximum permitted nesting depth.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Cannot write the value: nesting too deep: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" levels.");
        },
    },
}

fn lookup_catalog(tag: &Wtf8String) -> Option<&'static CatalogEntry> {
    let tag_str = tag.as_str()?;
    let name = tag_str
        .strip_prefix(PROBLEM_TAG_PREFIX)?
        .strip_suffix(PROBLEM_TAG_SUFFIX)?;
    CATALOG.iter().find(|entry| entry.name == name)
}

/// Renders a problem pickle's catalog message from its payload facts, in WTF-8
/// (preserving unpaired surrogates).
///
/// Returns `None` if `problem` is not a known `core.problem.<Name>@1` problem,
/// its payload is not a `record`, or any required or present field is missing
/// or of the wrong kind. Callers implementing `core:errors`'s `messageOf()`
/// fall back to the pickle's compact `debug` form on `None`.
pub fn render_problem_message(problem: &FabricPickle) -> Option<Wtf8String> {
    let entry = lookup_catalog(problem.tag())?;
    let Value::Record(record) = problem.payload() else {
        return None;
    };
    let mut out = Wtf8Buf::new();
    if (entry.render)(record, &mut out) {
        Some(out.into_string())
    } else {
        None
    }
}

#[derive(Clone, Debug)]
struct RuntimeErrorInner {
    problem: FabricPickle,
    ends_run: bool,
}

/// A runtime error carrying a problem [`FabricPickle`] (either a catalog
/// `core.problem.<Name>@1` problem or an arbitrary thrown pickle).
///
/// The payload is boxed so `Result<T, RuntimeError>` stays small on the stack
/// (16 bytes for `Result<bool, RuntimeError>`).
#[derive(Clone, Debug)]
pub struct RuntimeError {
    inner: Box<RuntimeErrorInner>,
}

impl RuntimeError {
    /// Creates a runtime error from a typed catalog [`Problem`], returning an
    /// error instead of panicking if any field exceeds data-model or catalog
    /// limits.
    pub fn try_new(problem: Problem) -> Result<Self, ProblemError> {
        Ok(Self::from_pickle(problem.try_into_pickle()?))
    }

    /// Creates a runtime error for a system-raised [`FabricPickle`], deriving
    /// `ends_run` from the catalog when the tag is a known system problem.
    ///
    /// User `throw` statements must use [`RuntimeError::thrown`] instead so
    /// thrown pickles never end the run.
    pub fn from_pickle(problem: FabricPickle) -> Self {
        let ends_run = lookup_catalog(problem.tag()).is_some_and(|e| e.ends_run);
        Self {
            inner: Box::new(RuntimeErrorInner { problem, ends_run }),
        }
    }

    /// Creates a runtime error for a user-thrown [`FabricPickle`].
    ///
    /// A thrown value never ends the run, even if its tag matches a system
    /// catalog problem that ends the run when raised by the runtime. Whether
    /// the error is self-located still follows the pickle's tag.
    pub fn thrown(problem: FabricPickle) -> Self {
        Self {
            inner: Box::new(RuntimeErrorInner {
                problem,
                ends_run: false,
            }),
        }
    }

    /// Marks this error as ending the run even when its catalog problem does
    /// not (for example, a syntax error raised past an implementation limit).
    pub fn ending_run(mut self) -> Self {
        self.inner.ends_run = true;
        self
    }

    /// Creates a `SymbolTooLong` error for [`MAX_SYMBOL_LENGTH`].
    pub fn symbol_too_long() -> Self {
        Self::try_new(Problem::SymbolTooLong {
            max: BigInt::from(MAX_SYMBOL_LENGTH),
        })
        .expect("MAX_SYMBOL_LENGTH fits within MAX_INT_BITS")
    }

    /// Creates an `ArrayTooLong` error for [`MAX_ARRAY_LENGTH`].
    pub fn array_too_long() -> Self {
        Self::try_new(Problem::ArrayTooLong {
            max: BigInt::from(MAX_ARRAY_LENGTH),
        })
        .expect("MAX_ARRAY_LENGTH fits within MAX_INT_BITS")
    }

    /// Creates an `IntTooLarge` error for [`MAX_INT_BITS`].
    pub fn int_too_large() -> Self {
        Self::try_new(Problem::IntTooLarge {
            max: BigInt::from(MAX_INT_BITS),
        })
        .expect("MAX_INT_BITS fits within MAX_INT_BITS")
    }

    /// Returns the underlying problem [`FabricPickle`].
    pub fn problem(&self) -> &FabricPickle {
        &self.inner.problem
    }

    /// Returns whether this error ends the run (cannot be caught by `try`).
    pub fn ends_run(&self) -> bool {
        self.inner.ends_run
    }

    /// Returns whether this error's catalog problem carries its own location,
    /// so no outer span should be prefixed when reporting it.
    pub fn is_self_located(&self) -> bool {
        lookup_catalog(self.inner.problem.tag()).is_some_and(|e| e.self_located)
    }

    /// Renders this error's catalog message from its pickle payload in WTF-8,
    /// or `None` if the pickle is not a well-formed catalog problem (in which
    /// case hosts format it via `flan_fval1::message_of` into its compact
    /// `debug` form).
    pub fn message(&self) -> Option<Wtf8String> {
        render_problem_message(&self.inner.problem)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use flan_util::Wtf8String;
    use num_bigint::BigInt;

    use super::{
        MAX_COMPARE_DEPTH, MAX_INT_BITS, MAX_SYMBOL_LENGTH, Problem, ProblemError, RuntimeError,
        render_problem_message,
    };
    use crate::pickle::FabricPickle;
    use crate::record::FabricRecord;
    use crate::value::Value;

    #[test]
    fn renders_catalog_problems_from_payload_and_preserves_wtf8() {
        let classes = RuntimeError::try_new(Problem::ComparedClassesDiffer {
            first_class_name: Wtf8String::from("Point"),
            second_class_name: Wtf8String::from("Int"),
        })
        .unwrap();
        assert_eq!(
            classes.problem().tag().as_str(),
            Some("core.problem.ComparedClassesDiffer@1")
        );
        assert!(!classes.ends_run());
        assert!(!classes.is_self_located());
        assert_eq!(
            classes.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot compare a value of class `Point` with one of class `Int`.")
        );

        // Non-graphic code points and unpaired surrogates in symbol facts are
        // escaped per `MessageText.contentOf()`.
        let lone_lead = Wtf8String::from_code_points([0x1b, 0x9b, 0x2028, 0xd800]).unwrap();
        let units = RuntimeError::try_new(Problem::ComparedUnitsDiffer {
            first: lone_lead,
            second: Wtf8String::from("s"),
        })
        .unwrap();
        assert_eq!(
            units.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot compare quants of different units: `\\e\\u{9b,2028,d800}`, `s`.")
        );

        // Int facts accept negative values and arbitrary bignums from payloads.
        let huge: BigInt = "1000000000000000000000000000000".parse().unwrap();
        let mut neg_map = BTreeMap::new();
        neg_map.insert(Wtf8String::from("max"), Value::int(-1));
        let neg_pickle = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::from_map(neg_map).unwrap()),
        )
        .unwrap();
        assert_eq!(
            render_problem_message(&neg_pickle)
                .as_ref()
                .and_then(Wtf8String::as_str),
            Some("`symbol` too long: more than -1 code points.")
        );

        let huge_err = RuntimeError::try_new(Problem::SymbolTooLong { max: huge }).unwrap();
        assert_eq!(
            huge_err.message().as_ref().and_then(Wtf8String::as_str),
            Some("`symbol` too long: more than 1000000000000000000000000000000 code points.")
        );

        let sym = RuntimeError::symbol_too_long();
        assert!(!sym.ends_run());
        assert_eq!(
            sym.message().as_ref().and_then(Wtf8String::as_str),
            Some(format!("`symbol` too long: more than {MAX_SYMBOL_LENGTH} code points.").as_str())
        );

        let deep = RuntimeError::try_new(Problem::ComparedTooDeep {
            max: BigInt::from(MAX_COMPARE_DEPTH),
        })
        .unwrap();
        assert!(deep.ends_run());
        assert_eq!(
            deep.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot compare the values: nesting too deep: more than 512 levels.")
        );

        let hole = RuntimeError::try_new(Problem::ArgsHaveHole {
            index: BigInt::from(2),
        })
        .unwrap();
        assert_eq!(
            hole.message().as_ref().and_then(Wtf8String::as_str),
            Some("Arguments must not have holes; index 2 is a hole.")
        );

        let not_wf = RuntimeError::try_new(Problem::NotWellFormed {
            format_name: Some(Wtf8String::from("fval1")),
            message: Wtf8String::from("Expected a value."),
            path: Some(Wtf8String::from("input.fval1")),
            line: Some(BigInt::from(2)),
            column: Some(BigInt::from(5)),
        })
        .unwrap();
        assert!(not_wf.is_self_located());
        assert!(!not_wf.ends_run());
        assert_eq!(
            not_wf.message().as_ref().and_then(Wtf8String::as_str),
            Some("input.fval1:2:5: Expected a value.")
        );

        let tag_err = RuntimeError::try_new(Problem::TagNotWritable {
            format_name: Wtf8String::from("fval1"),
            kind: Wtf8String::from("pickle"),
            tag: Wtf8String::from("BadTag"),
        })
        .unwrap();
        assert_eq!(
            tag_err.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot write the pickle tag `BadTag` as FVAL1.")
        );

        let unit_err = RuntimeError::try_new(Problem::QuantUnitNotWritable {
            format_name: Wtf8String::from("fval1"),
            unit: Wtf8String::from("bad unit"),
        })
        .unwrap();
        assert_eq!(
            unit_err.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot write the quant unit `bad unit` as FVAL1.")
        );

        let write_deep = RuntimeError::try_new(Problem::WrittenTooDeep {
            max: BigInt::from(512),
        })
        .unwrap();
        assert!(write_deep.ends_run());
        assert_eq!(
            write_deep.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot write the value: nesting too deep: more than 512 levels.")
        );

        // `StreamWriteFailed` renders with and without `objectName`.
        let write_named = RuntimeError::try_new(Problem::StreamWriteFailed {
            object_name: Some(Wtf8String::from("stdout")),
            why: Wtf8String::from("EBADF"),
        })
        .unwrap();
        assert!(!write_named.ends_run());
        assert_eq!(
            write_named.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot write to `stdout`: EBADF.")
        );
        let write_anon = RuntimeError::try_new(Problem::StreamWriteFailed {
            object_name: None,
            why: Wtf8String::from("ENOSPC"),
        })
        .unwrap();
        assert_eq!(
            write_anon.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot write to an output stream: ENOSPC.")
        );

        // Fallible construction never panics on oversized symbols, oversized ints,
        // or empty required strings.
        let over_sym = Wtf8String::from("a".repeat(MAX_SYMBOL_LENGTH + 1));
        assert_eq!(
            RuntimeError::try_new(Problem::ComparedClassesDiffer {
                first_class_name: over_sym,
                second_class_name: Wtf8String::from("Int"),
            })
            .unwrap_err(),
            ProblemError::SymbolTooLong
        );
        let over_int = BigInt::from(1u8) << MAX_INT_BITS;
        assert_eq!(
            RuntimeError::try_new(Problem::SymbolTooLong { max: over_int }).unwrap_err(),
            ProblemError::IntTooLarge
        );
        assert_eq!(
            RuntimeError::try_new(Problem::StreamWriteFailed {
                object_name: None,
                why: Wtf8String::empty(),
            })
            .unwrap_err(),
            ProblemError::EmptyField("why")
        );
        assert_eq!(
            RuntimeError::try_new(Problem::NotWellFormed {
                format_name: None,
                message: Wtf8String::empty(),
                path: None,
                line: None,
                column: None,
            })
            .unwrap_err(),
            ProblemError::EmptyField("message")
        );
        assert_eq!(
            RuntimeError::try_new(Problem::QuantUnitNotWritable {
                format_name: Wtf8String::empty(),
                unit: Wtf8String::from("m"),
            })
            .unwrap_err(),
            ProblemError::EmptyField("formatName")
        );
        assert_eq!(
            RuntimeError::try_new(Problem::TagNotWritable {
                format_name: Wtf8String::from("fval1"),
                kind: Wtf8String::empty(),
                tag: Wtf8String::from("BadTag"),
            })
            .unwrap_err(),
            ProblemError::EmptyField("kind")
        );
    }

    #[test]
    fn falls_back_on_unknown_pickles_and_malformed_facts_and_supports_ends_run_override() {
        // Missing required field -> None.
        let missing = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::empty()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&missing), None);

        // Wrong field kind -> None.
        let mut bad_kind = BTreeMap::new();
        bad_kind.insert(Wtf8String::from("max"), Value::string("1024"));
        let wrong_kind = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::from_map(bad_kind).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&wrong_kind), None);

        // Wrong optional field kind -> None.
        let mut bad_opt = BTreeMap::new();
        bad_opt.insert(Wtf8String::from("message"), Value::string("bad"));
        bad_opt.insert(Wtf8String::from("line"), Value::string("1"));
        let wrong_opt = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(bad_opt).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&wrong_opt), None);

        // `NotWellFormed` with `line` but no `column` falls back to compact debug.
        let mut line_no_col = BTreeMap::new();
        line_no_col.insert(Wtf8String::from("message"), Value::string("Oops."));
        line_no_col.insert(Wtf8String::from("line"), Value::int(1));
        let no_col_pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(line_no_col).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&no_col_pickle), None);

        // Empty required non-empty strings/symbols fall back to None.
        let mut empty_msg = BTreeMap::new();
        empty_msg.insert(Wtf8String::from("message"), Value::string(""));
        let empty_msg_pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(empty_msg).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_msg_pickle), None);

        let mut empty_fmt = BTreeMap::new();
        empty_fmt.insert(Wtf8String::from("formatName"), Value::symbol("").unwrap());
        empty_fmt.insert(Wtf8String::from("unit"), Value::symbol("m").unwrap());
        let empty_fmt_pickle = FabricPickle::new(
            "core.problem.QuantUnitNotWritable@1",
            Value::Record(FabricRecord::from_map(empty_fmt).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_fmt_pickle), None);

        let mut empty_kind = BTreeMap::new();
        empty_kind.insert(
            Wtf8String::from("formatName"),
            Value::symbol("fval1").unwrap(),
        );
        empty_kind.insert(Wtf8String::from("kind"), Value::symbol("").unwrap());
        empty_kind.insert(Wtf8String::from("tag"), Value::symbol("x").unwrap());
        let empty_kind_pickle = FabricPickle::new(
            "core.problem.TagNotWritable@1",
            Value::Record(FabricRecord::from_map(empty_kind).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_kind_pickle), None);

        // Non-record payload -> None.
        let non_rec = FabricPickle::new("core.problem.SymbolTooLong@1", Value::int(1024)).unwrap();
        assert_eq!(render_problem_message(&non_rec), None);

        // Arbitrary user-thrown pickle.
        let mut oops = BTreeMap::new();
        oops.insert(Wtf8String::from("x"), Value::int(1));
        let user_pickle = FabricPickle::new(
            "my.Oops@1",
            Value::Record(FabricRecord::from_map(oops).unwrap()),
        )
        .unwrap();
        let err = RuntimeError::from_pickle(user_pickle);
        assert_eq!(err.message(), None);
        assert!(!err.ends_run());
        assert!(!err.is_self_located());

        // `ending_run` overrides `ends_run` for non-ending problems (e.g. limit syntax errors).
        let err = err.ending_run();
        assert!(err.ends_run());

        // A user-thrown pickle never ends the run, even when its tag matches a
        // system problem that ends the run when raised by the runtime.
        let mut limit_map = BTreeMap::new();
        limit_map.insert(Wtf8String::from("max"), Value::int(1));
        let limit_pickle = FabricPickle::new(
            "core.problem.ArrayTooLong@1",
            Value::Record(FabricRecord::from_map(limit_map).unwrap()),
        )
        .unwrap();
        let raised = RuntimeError::from_pickle(limit_pickle.clone());
        assert!(raised.ends_run());
        let thrown = RuntimeError::thrown(limit_pickle);
        assert!(!thrown.ends_run());
        assert!(!thrown.is_self_located());
        assert_eq!(
            thrown.message().as_ref().and_then(Wtf8String::as_str),
            Some("Array too long: more than 1 elements.")
        );

        // Format name uppercasing is ASCII-only (`ßfval1` -> `ßFVAL1`).
        let mut fmt_map = BTreeMap::new();
        fmt_map.insert(
            Wtf8String::from("formatName"),
            Value::symbol("ßfval1").unwrap(),
        );
        fmt_map.insert(Wtf8String::from("unit"), Value::symbol("px").unwrap());
        let fmt_pickle = FabricPickle::new(
            "core.problem.QuantUnitNotWritable@1",
            Value::Record(FabricRecord::from_map(fmt_map).unwrap()),
        )
        .unwrap();
        assert_eq!(
            render_problem_message(&fmt_pickle)
                .as_ref()
                .and_then(Wtf8String::as_str),
            Some("Cannot write the quant unit `px` as ßFVAL1.")
        );
    }
}
