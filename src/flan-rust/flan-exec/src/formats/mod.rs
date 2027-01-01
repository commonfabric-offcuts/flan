//! Built-in data format methods (`.parse`, `.write`, `.reader`, `.readToEnd`)
//! and host dispatch over the pure JSON/JSONC (`json`) and FVJ1 (`fvj1`)
//! codecs, based on the JS implementation's `FabricDataFormat`,
//! `FabricDebugFormat`, `FabricValueFormat`, `FabricStringFormat`,
//! `FabricFlanCodeFormat`, `PrintFormat`, and `ValueFormatter`.

pub(crate) mod forwarder_stream;
mod fvj1;
mod json;
pub(crate) mod reader;

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use flan_ast::Program;
use flan_ast::core_ast::{CoreProgram, core_program_to_value};
use flan_data_model::{FabricBlob, MAX_STRING_LENGTH, Problem, RuntimeError, Value};
use flan_fval1::{
    DebugLimits, FormatMode, Layout, OutputSink, SpanKind, SyntaxError, SyntaxLocation,
    parse_value_wtf8,
};
use flan_parse::{
    CoreCheckOptions, ParseError, ParseMode, ParseOptions, ScopeBindings, check_core_syntax,
    lower_program, parse_imports_string, parse_program_string_with_options, prelude_scope_bindings,
};
use flan_tty::{
    AnsiRenderer, Color, MAX_WIDTH, MIN_WIDTH, Palette, PaletteKey, RESET, RenderWidth, Style,
};
use flan_util::{
    FlanString, FlanStringAtom, FlanStringAtomBuf, LineTally, SOURCE_PRELUDE, SOURCE_TEXT,
    content_of_string, exceeds_utf16_len, list_of, wtf8_utf16_len,
};
use num_bigint::BigInt;

use crate::heap::SessionHeap;
use crate::problem_err;
use crate::runtime_value::{
    DataFormatKind, OutputStreamHandle, RuntimeValue, write_runtime_value_with_indent_step,
    write_runtime_value_with_indent_step_and_state_and_limits,
};
use crate::session::{EvalError, InterruptSource};
use crate::vats::VatId;

use self::fvj1::{parse_fvj1_value, write_fvj1_value};
use self::json::{parse_json_value, write_json_value};

#[cfg(test)]
pub(crate) fn parse_fvj1_for_test(text: &FlanString) -> Result<Value, SyntaxError> {
    parse_fvj1_value(&text.to_utf8_bytes())
}

#[cfg(test)]
pub(crate) fn parse_json_for_test(
    text: &FlanStringAtom,
    allow_comments: bool,
) -> Result<Value, SyntaxError> {
    parse_json_value(&text.to_utf8_bytes(), allow_comments)
}
use self::reader::{
    AnyInputStream, FormatReaderHandle, read_whole_flan_code, read_whole_text, read_whole_value,
};

/// Default indentation step in spaces (`PrintFormat.DEFAULT_INDENT`).
const DEFAULT_INDENT: usize = 2;
/// Minimum indentation step in spaces (`PrintFormat.MIN_INDENT`).
const MIN_INDENT: usize = 1;
/// Maximum indentation step in spaces (`PrintFormat.MAX_INDENT`).
const MAX_INDENT: usize = 16;

/// JSONC prefix comment line (`JsonStringifier.JSONC_PREFIX`).
const JSONC_PREFIX: &str = "// -*- jsonc -*-";

/// Allowed keyword arguments for non-`debug` `.write()`.
const WRITE_KEYWORDS: &[&str] = &[
    "layout",
    "indent",
    "prefixed",
    "incrementalWrites",
    "palette",
    "width",
];

/// Allowed keyword arguments for `debug.write()`, `debugger.inspectTo()`, and
/// `debugger.format.write()`.
const DEBUG_WRITE_KEYWORDS: &[&str] = &[
    "layout",
    "indent",
    "prefixed",
    "incrementalWrites",
    "palette",
    "width",
    "maxDepth",
    "maxItems",
    "maxLength",
    "maxText",
    "maxLines",
];

/// Allowed keyword arguments for `debugger.inspect()`.
const INSPECT_KEYWORDS: &[&str] = &[
    "layout",
    "indent",
    "width",
    "maxDepth",
    "maxItems",
    "maxLength",
    "maxText",
    "maxLines",
];

/// Evaluates a method call on a built-in [`DataFormatKind`] object, or returns
/// `None` when the format does not support `method_name` so the caller reports
/// `ObjectLacksMethod`.
pub(crate) fn eval_data_format_method(
    df: DataFormatKind,
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    current_vat: VatId,
    next_iota_id: &mut i64,
    interrupt: Option<&InterruptSource>,
) -> Option<Result<Option<RuntimeValue>, EvalError>> {
    match (df, method_name.as_ascii()) {
        // `.write(stream, value, layout:, indent:, prefixed:, incrementalWrites:, palette:, width:)`
        (
            DataFormatKind::Debug
            | DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc,
            Some("write"),
        ) => Some(eval_write(df, method_name, args, keywords, interrupt)),

        // `.parse(text, path:)`
        (
            DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc
            | DataFormatKind::String,
            Some("parse"),
        ) => Some(eval_parse(df, method_name, args, keywords)),

        (DataFormatKind::FlanCode, Some("parse")) => {
            Some(eval_flan_code_parse(method_name, args, keywords))
        }

        // `.reader(stream)` / `string.reader(stream, split:)`
        (
            DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc
            | DataFormatKind::String,
            Some("reader"),
        ) => Some(eval_reader(
            df,
            method_name,
            args,
            keywords,
            current_vat,
            next_iota_id,
        )),

        // `.readToEnd(stream)`
        (
            DataFormatKind::FlanCode
            | DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc
            | DataFormatKind::String,
            Some("readToEnd"),
        ) => Some(eval_read_to_end(df, method_name, args, keywords)),

        _ => None,
    }
}

fn check_allowed_keywords(
    method_name: &FlanStringAtom,
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    allowed: &[&str],
) -> Result<(), EvalError> {
    if keywords
        .keys()
        .any(|k| !k.as_ascii().is_some_and(|s| allowed.contains(&s)))
    {
        let keys: Vec<FlanStringAtom> = keywords
            .keys()
            .filter(|k| !k.as_ascii().is_some_and(|s| allowed.contains(&s)))
            .cloned()
            .collect();
        return Err(EvalError::Runtime(problem_err(Problem::KeywordUnknown {
            callee: FlanStringAtom::from("method"),
            name: Some(method_name.clone()),
            keys,
        })));
    }
    Ok(())
}

fn check_method_arity(
    method_name: &FlanStringAtom,
    expected: usize,
    actual: usize,
) -> Result<(), EvalError> {
    if actual != expected {
        return Err(EvalError::Runtime(problem_err(Problem::ArgCount {
            callee: FlanStringAtom::from("method"),
            name: Some(method_name.clone()),
            min: BigInt::from(expected),
            max: Some(BigInt::from(expected)),
            actual: BigInt::from(actual),
        })));
    }
    Ok(())
}

fn method_arg_class(
    method_name: &FlanStringAtom,
    index: usize,
    expected: &[&'static str],
    actual: &RuntimeValue,
) -> RuntimeError {
    problem_err(Problem::ArgWrongClass {
        callee: FlanStringAtom::from("method"),
        name: method_name.clone(),
        index: BigInt::from(index),
        expected: expected.iter().map(|&s| FlanStringAtom::from(s)).collect(),
        class_name: actual.class_name(),
    })
}

fn eval_reader(
    df: DataFormatKind,
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    current_vat: VatId,
    next_iota_id: &mut i64,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    let allow_split = df == DataFormatKind::String;
    let allowed: &[&str] = if allow_split { &["split"] } else { &[] };
    check_allowed_keywords(method_name, keywords, allowed)?;

    let split_mode = if allow_split {
        if let Some(split_val) = keywords.get(&FlanStringAtom::from("split")) {
            let RuntimeValue::Data(Value::Symbol(sym)) = split_val else {
                return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                    key: FlanStringAtom::from("split"),
                    expected: vec![FlanStringAtom::from("Symbol")],
                    class_name: split_val.class_name(),
                    subject: FlanStringAtom::from("keyword"),
                })));
            };
            match sym.as_ascii() {
                Some("newlineSeparated") => (true, false),
                Some("newlineTerminated") => (true, true),
                Some("nullSeparated") => (false, false),
                Some("nullTerminated") => (false, true),
                _ => {
                    return Err(EvalError::Runtime(problem_err(Problem::ReadSplitUnknown {
                        name: sym.as_atom().clone(),
                    })));
                }
            }
        } else {
            (true, false)
        }
    } else {
        (true, false)
    };

    let reader = match &args[0] {
        RuntimeValue::RewindableInputStream(s) => {
            let id = *next_iota_id;
            *next_iota_id += 1;
            if df == DataFormatKind::String {
                FormatReaderHandle::for_string_in_vat(
                    id,
                    current_vat,
                    s.clone(),
                    split_mode.0,
                    split_mode.1,
                )
            } else {
                FormatReaderHandle::for_value_in_vat(id, current_vat, df, s.clone())
            }
        }
        RuntimeValue::Forwarder(fwd) => {
            let id = *next_iota_id;
            *next_iota_id += 1;
            if df == DataFormatKind::String {
                FormatReaderHandle::for_string_forwarder(
                    id,
                    current_vat,
                    fwd.clone(),
                    split_mode.0,
                    split_mode.1,
                )
            } else {
                FormatReaderHandle::for_value_forwarder(id, current_vat, df, fwd.clone())
            }
        }
        RuntimeValue::InputStream(_) => {
            return Err(EvalError::Runtime(problem_err(
                Problem::StreamNotRewindable {},
            )));
        }
        other => {
            return Err(EvalError::Runtime(method_arg_class(
                method_name,
                1,
                &["RewindableInputStream"],
                other,
            )));
        }
    };

    Ok(Some(RuntimeValue::FormatReader(reader)))
}

fn eval_read_to_end(
    df: DataFormatKind,
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    check_allowed_keywords(method_name, keywords, &[])?;

    let stream = match &args[0] {
        RuntimeValue::InputStream(s) => AnyInputStream::Plain(s),
        RuntimeValue::RewindableInputStream(s) => AnyInputStream::Rewindable(s),
        RuntimeValue::Forwarder(_) => {
            unreachable!("the evaluator reads from a `Forwarder` itself")
        }
        other => {
            return Err(EvalError::Runtime(method_arg_class(
                method_name,
                1,
                &["InputStream"],
                other,
            )));
        }
    };

    match df {
        DataFormatKind::FlanCode => {
            let val = read_whole_flan_code(stream)?;
            Ok(Some(RuntimeValue::Data(val)))
        }
        DataFormatKind::String => {
            let (text, _) = read_whole_text(stream, df.name())?;
            Ok(Some(RuntimeValue::Data(Value::string(text))))
        }
        DataFormatKind::Fval1
        | DataFormatKind::Fvj1
        | DataFormatKind::Json
        | DataFormatKind::Jsonc => {
            let val = read_whole_value(df, stream)?;
            Ok(Some(RuntimeValue::Data(val)))
        }
        DataFormatKind::Debug => unreachable!(),
    }
}

// ---------------------------------------------------------------------------
// `.parse(text, path:)`
// ---------------------------------------------------------------------------

fn eval_parse(
    df: DataFormatKind,
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    check_allowed_keywords(method_name, keywords, &["path"])?;

    let path: FlanStringAtom = match keywords.get(&FlanStringAtom::from("path")) {
        None => FlanStringAtom::from(SOURCE_TEXT),
        Some(RuntimeValue::Data(Value::String(s))) => s.clone().into(),
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                key: FlanStringAtom::from("path"),
                expected: vec![FlanStringAtom::from("String")],
                class_name: other.class_name(),
                subject: FlanStringAtom::from("keyword"),
            })));
        }
    };

    let text: Cow<'_, [u8]> = match &args[0] {
        RuntimeValue::Data(Value::String(s)) => s.to_utf8_bytes(),
        RuntimeValue::Data(Value::Blob(b)) => utf8_bytes_of_blob(b, df.name(), &path)?,
        other => {
            return Err(EvalError::Runtime(method_arg_class(
                method_name,
                1,
                &["String", "Blob"],
                other,
            )));
        }
    };
    if exceeds_utf16_len(&text, MAX_STRING_LENGTH) {
        return Err(EvalError::Runtime(problem_err(Problem::TextTooLong {
            max: BigInt::from(MAX_STRING_LENGTH),
        })));
    }

    let format_name = df.name();
    let wrap_err = |e: SyntaxError| {
        EvalError::Runtime(
            e.into_runtime_error_with_path(Some(format_name), Some(&path))
                .expect("static format name fits MAX_SYMBOL_LENGTH"),
        )
    };
    let val = match df {
        DataFormatKind::String => Value::string(FlanStringAtom::from_utf8_bytes(&text)),
        DataFormatKind::Fval1 => parse_value_wtf8(&text, None).map_err(wrap_err)?,
        DataFormatKind::Json => parse_json_value(&text, false).map_err(wrap_err)?,
        DataFormatKind::Jsonc => parse_json_value(&text, true).map_err(wrap_err)?,
        DataFormatKind::Fvj1 => parse_fvj1_value(&text).map_err(wrap_err)?,
        DataFormatKind::Debug | DataFormatKind::FlanCode => unreachable!(),
    };
    Ok(Some(RuntimeValue::Data(val)))
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum FlanCodeForm {
    Program,
    TopLevel,
    Expression,
    Module,
}

impl FlanCodeForm {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Program => "program",
            Self::TopLevel => "topLevel",
            Self::Expression => "expression",
            Self::Module => "module",
        }
    }
}

/// Makes an error of Flan code one which a program can catch.
fn code_error(error: ParseError) -> EvalError {
    let format_name = DataFormatKind::FlanCode.name();
    match error {
        ParseError::Syntax(syn) => EvalError::Runtime(
            syn.into_runtime_error(Some(format_name))
                .expect("static format name fits MAX_SYMBOL_LENGTH"),
        ),
        ParseError::Runtime(r) => EvalError::Runtime(r),
    }
}

/// Parses Flan code of a kind.
fn parse_code(
    text: &FlanString,
    path: &FlanStringAtom,
    mode: ParseMode,
    prelude: &ScopeBindings,
    options: ParseOptions,
) -> Result<Program, EvalError> {
    let top_level = HashMap::new();
    parse_program_string_with_options(text, Some(path), mode, prelude, &top_level, options)
        .map_err(code_error)
}

/// Checks what's parsed, and lowered.
fn check_code(
    program: &CoreProgram,
    text: &FlanString,
    path: &FlanStringAtom,
) -> Result<(), EvalError> {
    let options = CoreCheckOptions::default();
    check_core_syntax(program, &text.to_string_lossy(), Some(path), options, &[])
        .map_err(code_error)
}

/// Parses the program of a file which is no project's, as `flan` does.
pub(crate) fn parse_other_file(
    text: &FlanString,
    path: &FlanString,
) -> Result<CoreProgram, EvalError> {
    let path = FlanStringAtom::from(path.clone());
    let prelude = prelude_scope_bindings(&[]);
    let options = ParseOptions::default();
    let program = parse_code(text, &path, ParseMode::OtherFile, &prelude, options)?;
    let program = lower_program(&program, &[], None);
    check_code(&program, text, &path)?;
    Ok(program)
}

fn eval_flan_code_parse(
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    check_allowed_keywords(
        method_name,
        keywords,
        &["form", "itemName", "path", "prelude"],
    )?;

    let form = match keywords.get(&FlanStringAtom::from("form")) {
        None => FlanCodeForm::Program,
        Some(RuntimeValue::Data(Value::Symbol(sym))) => match sym.as_ascii() {
            Some("program") => FlanCodeForm::Program,
            Some("topLevel") => FlanCodeForm::TopLevel,
            Some("expression") => FlanCodeForm::Expression,
            Some("module") => FlanCodeForm::Module,
            _ => {
                let mut actual = FlanStringAtomBuf::from("`@");
                actual.push_string(sym.as_atom());
                actual.push_str("`");
                return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                    key: FlanStringAtom::from("form"),
                    expected: FlanStringAtom::from(
                        "`@program`, `@topLevel`, `@expression`, or `@module`",
                    ),
                    actual: actual.into_atom(),
                    subject: FlanStringAtom::from("keyword"),
                })));
            }
        },
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                key: FlanStringAtom::from("form"),
                expected: vec![FlanStringAtom::from("Symbol")],
                class_name: other.class_name(),
                subject: FlanStringAtom::from("keyword"),
            })));
        }
    };

    let item_name = match keywords.get(&FlanStringAtom::from("itemName")) {
        None => None,
        Some(RuntimeValue::Data(Value::Symbol(sym))) => Some(sym.as_atom().clone()),
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                key: FlanStringAtom::from("itemName"),
                expected: vec![FlanStringAtom::from("Symbol")],
                class_name: other.class_name(),
                subject: FlanStringAtom::from("keyword"),
            })));
        }
    };

    let path: FlanStringAtom = match keywords.get(&FlanStringAtom::from("path")) {
        None => FlanStringAtom::from(SOURCE_TEXT),
        Some(RuntimeValue::Data(Value::String(s))) => s.clone().into(),
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                key: FlanStringAtom::from("path"),
                expected: vec![FlanStringAtom::from("String")],
                class_name: other.class_name(),
                subject: FlanStringAtom::from("keyword"),
            })));
        }
    };

    let extra_prelude = match keywords.get(&FlanStringAtom::from("prelude")) {
        None => Vec::new(),
        Some(RuntimeValue::Data(Value::String(s))) => {
            let univ_scope = prelude_scope_bindings(&[]);
            let prelude_path = FlanStringAtom::from(SOURCE_PRELUDE);
            parse_imports_string(s, Some(&prelude_path), &univ_scope).map_err(code_error)?
        }
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                key: FlanStringAtom::from("prelude"),
                expected: vec![FlanStringAtom::from("String")],
                class_name: other.class_name(),
                subject: FlanStringAtom::from("keyword"),
            })));
        }
    };

    if item_name.is_some() && form != FlanCodeForm::TopLevel {
        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
            key: FlanStringAtom::from("form"),
            expected: FlanStringAtom::from("`@topLevel` with `itemName`"),
            actual: FlanStringAtom::from(format!("`@{}`", form.as_str())),
            subject: FlanStringAtom::from("keyword"),
        })));
    }

    let text: Cow<'_, FlanString> = match &args[0] {
        RuntimeValue::Data(Value::String(s)) => Cow::Borrowed(s),
        RuntimeValue::Data(Value::Blob(b)) => {
            let bytes = utf8_bytes_of_blob(b, DataFormatKind::FlanCode.name(), &path)?;
            Cow::Owned(FlanStringAtom::from_utf8_bytes(&bytes).into())
        }
        other => {
            return Err(EvalError::Runtime(method_arg_class(
                method_name,
                1,
                &["String", "Blob"],
                other,
            )));
        }
    };
    if text.utf16_len() > MAX_STRING_LENGTH {
        return Err(EvalError::Runtime(problem_err(Problem::TextTooLong {
            max: BigInt::from(MAX_STRING_LENGTH),
        })));
    }

    let prelude_scope = prelude_scope_bindings(&extra_prelude);
    let mode = match form {
        FlanCodeForm::Program => ParseMode::Program,
        FlanCodeForm::TopLevel => ParseMode::TopLevel,
        FlanCodeForm::Expression => ParseMode::Expression,
        FlanCodeForm::Module => ParseMode::Module,
    };
    let opts = ParseOptions {
        keep_docs: false,
        origin: Default::default(),
        bound_inside: item_name.clone(),
    };
    let program = parse_code(&text, &path, mode, &prelude_scope, opts)?;
    let top_level = if form == FlanCodeForm::TopLevel {
        Some(item_name.as_ref())
    } else {
        None
    };
    let core_prog = lower_program(&program, &extra_prelude, top_level);
    check_code(&core_prog, &text, &path)?;
    if form == FlanCodeForm::Expression && !program.is_single_expr {
        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
            key: FlanStringAtom::from("form"),
            expected: FlanStringAtom::from("for one expression"),
            actual: FlanStringAtom::from("`@expression` for statements"),
            subject: FlanStringAtom::from("keyword"),
        })));
    }

    let val = core_program_to_value(&core_prog)?;
    Ok(Some(RuntimeValue::Data(val)))
}

/// Returns the bytes of a `blob` which is to be UTF-8, or reports `NotWellFormed` with exact
/// byte offset and 1-based line/column across `\r`, `\n`, and `\r\n` on the
/// first invalid byte sequence (matching `Utf8.decode`).
fn utf8_bytes_of_blob<'a>(
    blob: &'a FabricBlob,
    format_name: &'static str,
    path: &FlanStringAtom,
) -> Result<Cow<'a, [u8]>, EvalError> {
    let bytes = blob.to_bytes();
    match std::str::from_utf8(&bytes) {
        Ok(_) => Ok(bytes),
        Err(err) => {
            let offset = err.valid_up_to();
            let valid_prefix = std::str::from_utf8(&bytes[..offset]).expect("valid UTF-8 prefix");
            let mut tally = LineTally::new();
            tally.add_str(valid_prefix);
            let syn = SyntaxError::new(
                format!("Invalid UTF-8 byte sequence at byte {offset}."),
                SyntaxLocation {
                    path: Some(path.clone()),
                    line: Some(tally.line()),
                    column: Some(tally.column()),
                },
            );
            Err(EvalError::Runtime(
                syn.into_runtime_error(Some(format_name))
                    .expect("static format name fits MAX_SYMBOL_LENGTH"),
            ))
        }
    }
}

// ---------------------------------------------------------------------------
// `.write(stream, value, ...)`
// ---------------------------------------------------------------------------

struct WriteOptions<'a> {
    layout: Layout,
    indent: usize,
    prefixed: bool,
    incremental_writes: bool,
    state_heap: Option<&'a SessionHeap>,
    palette: Option<&'a RuntimeValue>,
    width: Option<WidthSpec>,
    debug_limits: DebugLimits,
}

enum WidthSpec {
    Unlimited,
    Int(BigInt),
}

fn parse_limit_option(
    key: &FlanStringAtom,
    value: &RuntimeValue,
    subject: &FlanStringAtom,
) -> Result<Option<usize>, EvalError> {
    match value {
        RuntimeValue::Data(Value::Int(n)) => {
            let bi = n.as_bigint();
            if bi >= &BigInt::from(1) {
                return Ok(usize::try_from(bi).ok());
            }
            Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                key: key.clone(),
                expected: FlanStringAtom::from("a positive integer or `@none`"),
                actual: FlanStringAtom::from(bi.to_string()),
                subject: subject.clone(),
            })))
        }
        RuntimeValue::Data(Value::Symbol(sym)) => {
            if sym.as_ascii() == Some("none") {
                return Ok(None);
            }
            Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                key: key.clone(),
                expected: FlanStringAtom::from("a positive integer or `@none`"),
                actual: FlanStringAtom::from(format!("`@{}`", content_of_string(sym.as_atom()))),
                subject: subject.clone(),
            })))
        }
        _ => Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
            key: key.clone(),
            expected: vec![FlanStringAtom::from("Int"), FlanStringAtom::from("Symbol")],
            class_name: value.class_name(),
            subject: subject.clone(),
        }))),
    }
}

fn parse_write_options<'a>(
    df: DataFormatKind,
    keywords: &'a BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<WriteOptions<'a>, EvalError> {
    let format_name = df.name();
    let subject = FlanStringAtom::from("keyword");
    let mut layout_sym: Option<FlanStringAtom> = None;
    let mut prefixed: Option<bool> = None;
    let mut indent: Option<usize> = None;
    let mut incremental_writes = false;
    let mut palette: Option<&'a RuntimeValue> = None;
    let mut width: Option<WidthSpec> = None;
    let mut max_depth: Option<Option<usize>> = None;
    let mut max_items: Option<Option<usize>> = None;
    let mut max_length: Option<Option<usize>> = None;
    let mut max_text: Option<Option<usize>> = None;
    let mut max_lines: Option<Option<usize>> = None;

    for (key, value) in keywords {
        match key.as_ascii() {
            Some("layout") => {
                let RuntimeValue::Data(Value::Symbol(sym)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![FlanStringAtom::from("Symbol")],
                        class_name: value.class_name(),
                        subject,
                    })));
                };
                if !matches!(sym.as_ascii(), Some("compact" | "indented")) {
                    return Err(EvalError::Runtime(problem_err(
                        Problem::PrintLayoutUnknown {
                            name: sym.as_atom().clone(),
                        },
                    )));
                }
                layout_sym = Some(sym.as_atom().clone());
            }
            Some("prefixed") => {
                let RuntimeValue::Data(Value::Boolean(b)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![FlanStringAtom::from("Boolean")],
                        class_name: value.class_name(),
                        subject,
                    })));
                };
                prefixed = Some(*b);
            }
            Some("indent") => {
                let RuntimeValue::Data(Value::Int(n)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![FlanStringAtom::from("Int")],
                        class_name: value.class_name(),
                        subject,
                    })));
                };
                let bi = n.as_bigint();
                if bi < &BigInt::from(MIN_INDENT) || bi > &BigInt::from(MAX_INDENT) {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                        key: key.clone(),
                        expected: FlanStringAtom::from(format!(
                            "an integer from {MIN_INDENT} through {MAX_INDENT}"
                        )),
                        actual: FlanStringAtom::from(bi.to_string()),
                        subject,
                    })));
                }
                indent = Some(usize::try_from(bi).expect("1..=16 fits usize"));
            }
            Some("incrementalWrites") => {
                let RuntimeValue::Data(Value::Boolean(b)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![FlanStringAtom::from("Boolean")],
                        class_name: value.class_name(),
                        subject,
                    })));
                };
                incremental_writes = *b;
            }
            Some("palette") => {
                if !matches!(
                    value,
                    RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
                ) {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![FlanStringAtom::from("Record")],
                        class_name: value.class_name(),
                        subject,
                    })));
                }
                palette = Some(value);
            }
            Some("width") => match value {
                RuntimeValue::Data(Value::Int(n)) => {
                    width = Some(WidthSpec::Int(n.as_bigint().clone()));
                }
                RuntimeValue::Data(Value::Symbol(sym)) => {
                    if sym.as_ascii() != Some("none") {
                        return Err(EvalError::Runtime(problem_err(Problem::WidthUnknown {
                            subject,
                            name: sym.as_atom().clone(),
                        })));
                    }
                    width = Some(WidthSpec::Unlimited);
                }
                _ => {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![FlanStringAtom::from("Int"), FlanStringAtom::from("Symbol")],
                        class_name: value.class_name(),
                        subject,
                    })));
                }
            },
            Some("maxDepth") => {
                max_depth = Some(parse_limit_option(key, value, &subject)?);
            }
            Some("maxItems") => {
                max_items = Some(parse_limit_option(key, value, &subject)?);
            }
            Some("maxLength") => {
                max_length = Some(parse_limit_option(key, value, &subject)?);
            }
            Some("maxText") => {
                max_text = Some(parse_limit_option(key, value, &subject)?);
            }
            Some("maxLines") => {
                max_lines = Some(parse_limit_option(key, value, &subject)?);
            }
            _ => {
                let keys: Vec<FlanStringAtom> = keywords
                    .keys()
                    .filter(|k| {
                        !matches!(
                            k.as_ascii(),
                            Some(
                                "layout"
                                    | "prefixed"
                                    | "indent"
                                    | "incrementalWrites"
                                    | "palette"
                                    | "width"
                                    | "maxDepth"
                                    | "maxItems"
                                    | "maxLength"
                                    | "maxText"
                                    | "maxLines"
                            )
                        )
                    })
                    .cloned()
                    .collect();
                return Err(EvalError::Runtime(problem_err(Problem::OptionUnknown {
                    keys,
                    subject,
                })));
            }
        }
    }

    let takes_prefix = matches!(df, DataFormatKind::Fval1 | DataFormatKind::Jsonc);
    if df == DataFormatKind::Fvj1 && layout_sym.is_some() {
        return Err(EvalError::Runtime(problem_err(
            Problem::OptionNotForFormat {
                key: FlanStringAtom::from("layout"),
                format_name: FlanStringAtom::from(format_name),
                subject,
            },
        )));
    }
    if prefixed.is_some() && !takes_prefix {
        return Err(EvalError::Runtime(problem_err(
            Problem::OptionNotForFormat {
                key: FlanStringAtom::from("prefixed"),
                format_name: FlanStringAtom::from(format_name),
                subject,
            },
        )));
    }
    if indent.is_some() && df == DataFormatKind::Fvj1 {
        return Err(EvalError::Runtime(problem_err(
            Problem::OptionNotForFormat {
                key: FlanStringAtom::from("indent"),
                format_name: FlanStringAtom::from(format_name),
                subject,
            },
        )));
    }
    if indent.is_some() && layout_sym.as_ref().and_then(FlanStringAtom::as_ascii) == Some("compact")
    {
        return Err(EvalError::Runtime(problem_err(Problem::OptionExcluded {
            key: FlanStringAtom::from("indent"),
            other: FlanStringAtom::from("layout: @compact"),
            subject,
        })));
    }
    if df != DataFormatKind::Debug {
        let first_limit = [
            ("maxDepth", max_depth.is_some()),
            ("maxItems", max_items.is_some()),
            ("maxLength", max_length.is_some()),
            ("maxLines", max_lines.is_some()),
            ("maxText", max_text.is_some()),
        ]
        .into_iter()
        .find_map(|(k, given)| given.then_some(k));
        if let Some(limit_key) = first_limit {
            return Err(EvalError::Runtime(problem_err(
                Problem::OptionNotForFormat {
                    key: FlanStringAtom::from(limit_key),
                    format_name: FlanStringAtom::from(format_name),
                    subject,
                },
            )));
        }
    } else if max_lines.is_some()
        && layout_sym.as_ref().and_then(FlanStringAtom::as_ascii) == Some("compact")
    {
        return Err(EvalError::Runtime(problem_err(Problem::OptionExcluded {
            key: FlanStringAtom::from("maxLines"),
            other: FlanStringAtom::from("layout: @compact"),
            subject,
        })));
    }

    let layout = if df == DataFormatKind::Fvj1
        || layout_sym.as_ref().and_then(FlanStringAtom::as_ascii) == Some("compact")
    {
        Layout::Compact
    } else {
        Layout::Indented
    };

    let defaults = DebugLimits::default_for(layout);
    let whole = if max_text.is_some() || max_lines.is_some() {
        DebugLimits::NONE
    } else {
        defaults
    };
    let debug_limits = DebugLimits {
        max_depth: max_depth.unwrap_or(defaults.max_depth),
        max_items: max_items.unwrap_or(defaults.max_items),
        max_length: max_length.unwrap_or(defaults.max_length),
        max_text: max_text.unwrap_or(whole.max_text),
        max_lines: max_lines.unwrap_or(whole.max_lines),
    };

    Ok(WriteOptions {
        layout,
        indent: indent.unwrap_or(DEFAULT_INDENT),
        prefixed: prefixed.unwrap_or(false),
        incremental_writes,
        state_heap: None,
        palette,
        width,
        debug_limits,
    })
}

fn parse_explicit_style(
    opts: &WriteOptions<'_>,
    subject: &str,
) -> Result<(Option<Palette>, Option<RenderWidth>), EvalError> {
    let explicit_palette = match opts.palette {
        None => None,
        Some(val) => Some(parse_palette_runtime_value(val).map_err(|why| {
            EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
                key: FlanStringAtom::from("palette"),
                expected: Some(FlanStringAtom::from("a palette record")),
                why: FlanStringAtom::from(why),
                subject: FlanStringAtom::from(subject),
            }))
        })?),
    };

    let explicit_width = match &opts.width {
        None => None,
        Some(WidthSpec::Unlimited) => Some(RenderWidth::Unlimited),
        Some(WidthSpec::Int(bi)) => {
            if bi < &BigInt::from(MIN_WIDTH) || bi > &BigInt::from(MAX_WIDTH) {
                return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                    key: FlanStringAtom::from("width"),
                    expected: FlanStringAtom::from(format!(
                        "an integer from {MIN_WIDTH} through {MAX_WIDTH}, or `@none`"
                    )),
                    actual: FlanStringAtom::from(bi.to_string()),
                    subject: FlanStringAtom::from(subject),
                })));
            }
            let cols = usize::try_from(bi).expect("MIN_WIDTH..=MAX_WIDTH fits usize");
            Some(RenderWidth::Columns(cols))
        }
    };

    if explicit_width == Some(RenderWidth::Unlimited)
        && explicit_palette
            .as_ref()
            .is_some_and(|p| p.has(PaletteKey::Kind(SpanKind::Border)))
    {
        return Err(EvalError::Runtime(problem_err(
            Problem::BorderWithoutWidth {},
        )));
    }

    Ok((explicit_palette, explicit_width))
}

fn parse_palette_runtime_value(val: &RuntimeValue) -> Result<Palette, String> {
    match val {
        RuntimeValue::Data(v) => Palette::from_value(v),
        RuntimeValue::RuntimeRecord(map) => {
            let unknown: Vec<&FlanStringAtom> = map
                .keys()
                .filter(|k| k.as_ascii().and_then(PaletteKey::from_name).is_none())
                .collect();
            if !unknown.is_empty() {
                let noun = if unknown.len() == 1 { "kind" } else { "kinds" };
                return Err(format!(
                    "Unknown span {noun}: {}.",
                    list_of(&unknown, "and")
                ));
            }
            for member in map.values() {
                if !matches!(member, RuntimeValue::Data(Value::Null)) {
                    parse_style_runtime_value(member)?;
                }
            }
            unreachable!("RuntimeRecord palette must contain a non-data runtime object")
        }
        _ => unreachable!("checked Record"),
    }
}

fn build_standalone_renderer(
    explicit_palette: Option<Palette>,
    explicit_width: Option<RenderWidth>,
    subject: &str,
) -> Result<Option<AnsiRenderer>, EvalError> {
    let width = explicit_width.unwrap_or(RenderWidth::Unlimited);
    if width == RenderWidth::Unlimited
        && explicit_palette
            .as_ref()
            .is_some_and(|p| p.has(PaletteKey::Kind(SpanKind::Border)))
    {
        return Err(EvalError::Runtime(problem_err(
            Problem::BorderWithoutWidth {},
        )));
    }
    if explicit_palette.is_none() && width.is_unlimited() {
        return Ok(None);
    }
    let renderer =
        AnsiRenderer::new(explicit_palette.unwrap_or_default(), width).map_err(|why| {
            EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
                key: FlanStringAtom::from("palette"),
                expected: Some(FlanStringAtom::from("a palette record")),
                why: FlanStringAtom::from(why),
                subject: FlanStringAtom::from(subject),
            }))
        })?;
    Ok(Some(renderer))
}

fn build_stream_renderer(
    stream: &OutputStreamHandle,
    explicit_palette: Option<Palette>,
    explicit_width: Option<RenderWidth>,
    subject: &str,
) -> Result<Option<AnsiRenderer>, EvalError> {
    let (default_palette, width) =
        stream.resolve_default_style(explicit_palette.is_some(), explicit_width)?;
    let palette = explicit_palette.or(default_palette);

    if width == RenderWidth::Unlimited
        && palette
            .as_ref()
            .is_some_and(|p| p.has(PaletteKey::Kind(SpanKind::Border)))
    {
        return Err(EvalError::Runtime(problem_err(
            Problem::BorderWithoutWidth {},
        )));
    }

    if palette.is_none() && width.is_unlimited() {
        return Ok(None);
    }

    let renderer = AnsiRenderer::new(palette.unwrap_or_default(), width).map_err(|why| {
        EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
            key: FlanStringAtom::from("palette"),
            expected: Some(FlanStringAtom::from("a palette record")),
            why: FlanStringAtom::from(why),
            subject: FlanStringAtom::from(subject),
        }))
    })?;
    Ok(Some(renderer))
}

fn eval_write(
    df: DataFormatKind,
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    interrupt: Option<&InterruptSource>,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 2, args.len())?;
    let allowed = if df == DataFormatKind::Debug {
        DEBUG_WRITE_KEYWORDS
    } else {
        WRITE_KEYWORDS
    };
    check_allowed_keywords(method_name, keywords, allowed)?;

    let RuntimeValue::OutputStream(stream) = &args[0] else {
        return Err(EvalError::Runtime(method_arg_class(
            method_name,
            1,
            &["OutputStream"],
            &args[0],
        )));
    };

    let opts = parse_write_options(df, keywords)?;
    stream.check_open()?;
    let (explicit_palette, explicit_width) = parse_explicit_style(&opts, "print")?;
    let renderer = build_stream_renderer(stream, explicit_palette, explicit_width, "print")?;
    write_formatted_to_stream(df, stream, &args[1], &opts, renderer.as_ref(), interrupt)?;
    Ok(None)
}

/// Evaluates `debugger.inspect(value, layout:, indent:, width:)`, returning
/// the plain `debug` rendering of `value` with user-object state and no
/// trailing newline.
pub(crate) fn eval_debugger_inspect(
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    heap: &SessionHeap,
    interrupt: Option<&InterruptSource>,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    check_allowed_keywords(method_name, keywords, INSPECT_KEYWORDS)?;

    let mut opts = parse_write_options(DataFormatKind::Debug, keywords)?;
    opts.state_heap = Some(heap);
    let (explicit_palette, explicit_width) = parse_explicit_style(&opts, "print")?;
    let renderer = build_standalone_renderer(explicit_palette, explicit_width, "print")?;
    let text = render_formatted_string(
        DataFormatKind::Debug,
        &args[0],
        &opts,
        renderer.as_ref(),
        interrupt,
    )?;
    Ok(Some(RuntimeValue::Data(Value::string(text))))
}

/// Evaluates `debugger.inspectTo(value, stream, ...)` (value first, stream
/// second), writing `value` in `debug` form with user-object state to `stream`.
pub(crate) fn eval_debugger_inspect_to(
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    heap: &SessionHeap,
    interrupt: Option<&InterruptSource>,
) -> Result<Option<RuntimeValue>, EvalError> {
    write_with_state_to(method_name, 2, args, keywords, heap, interrupt)
}

/// Evaluates `debugger.format.write(stream, value, ...)` (stream first, value
/// second), writing `value` in `debug` form with user-object state to `stream`.
pub(crate) fn eval_debugger_format_write(
    method_name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    heap: &SessionHeap,
    interrupt: Option<&InterruptSource>,
) -> Result<Option<RuntimeValue>, EvalError> {
    write_with_state_to(method_name, 1, args, keywords, heap, interrupt)
}

fn write_with_state_to(
    method_name: &FlanStringAtom,
    stream_arg_index: usize,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    heap: &SessionHeap,
    interrupt: Option<&InterruptSource>,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 2, args.len())?;
    check_allowed_keywords(method_name, keywords, DEBUG_WRITE_KEYWORDS)?;

    let (stream_arg, value_arg) = if stream_arg_index == 1 {
        (&args[0], &args[1])
    } else {
        (&args[1], &args[0])
    };
    let RuntimeValue::OutputStream(stream) = stream_arg else {
        return Err(EvalError::Runtime(method_arg_class(
            method_name,
            stream_arg_index,
            &["OutputStream"],
            stream_arg,
        )));
    };

    let mut opts = parse_write_options(DataFormatKind::Debug, keywords)?;
    opts.state_heap = Some(heap);
    stream.check_open()?;
    let (explicit_palette, explicit_width) = parse_explicit_style(&opts, "print")?;
    let renderer = build_stream_renderer(stream, explicit_palette, explicit_width, "print")?;
    write_formatted_to_stream(
        DataFormatKind::Debug,
        stream,
        value_arg,
        &opts,
        renderer.as_ref(),
        interrupt,
    )?;
    Ok(None)
}

/// Validates the `style:` keyword argument of `OutputStream.printStr` and
/// renders `text` with each non-empty `\n`-separated line wrapped in the
/// style's SGR sequence and reset (`ValueFormatter.printedStringOf`).
pub(crate) fn render_styled_print_str(
    text: &str,
    style_val: &RuntimeValue,
) -> Result<String, EvalError> {
    if !matches!(
        style_val,
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
    ) {
        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
            key: FlanStringAtom::from("style"),
            expected: vec![FlanStringAtom::from("Record")],
            class_name: style_val.class_name(),
            subject: FlanStringAtom::from("keyword"),
        })));
    }

    let span_style = parse_style_runtime_value(style_val).map_err(|why| {
        EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
            key: FlanStringAtom::from("style"),
            expected: Some(FlanStringAtom::from("a style record")),
            why: FlanStringAtom::from(why),
            subject: FlanStringAtom::from("print"),
        }))
    })?;

    if span_style.is_empty() || text.is_empty() {
        return Ok(text.to_string());
    }

    let seq = AnsiRenderer::sequence_for(span_style);
    let mut out = String::with_capacity(text.len() + seq.len() + RESET.len());
    for (index, line) in text.split('\n').enumerate() {
        if index != 0 {
            out.push('\n');
        }
        if !line.is_empty() {
            out.push_str(&seq);
            out.push_str(line);
            out.push_str(RESET);
        }
    }
    Ok(out)
}

fn parse_style_runtime_value(val: &RuntimeValue) -> Result<Style, String> {
    match val {
        RuntimeValue::Data(v) => Style::from_value(v),
        RuntimeValue::RuntimeRecord(map) => {
            let unknown: Vec<&FlanStringAtom> = map
                .keys()
                .filter(|k| !matches!(k.as_ascii(), Some("background" | "bold" | "color" | "dim")))
                .collect();
            if !unknown.is_empty() {
                let noun = if unknown.len() == 1 {
                    "option"
                } else {
                    "options"
                };
                return Err(format!(
                    "`style` has unrecognized {noun} {}.",
                    list_of(&unknown, "and")
                ));
            }
            let mut data_entries = BTreeMap::new();
            for (key, member) in map.iter() {
                match key.as_ascii() {
                    Some("bold" | "dim") => match member {
                        RuntimeValue::Data(v @ (Value::Null | Value::Boolean(_))) => {
                            data_entries.insert(key.clone(), v.clone());
                        }
                        _ => {
                            return Err(format!(
                                "`{}` must be a `Boolean` or a `Null`.",
                                key.as_ascii().unwrap_or("")
                            ));
                        }
                    },
                    Some("color" | "background") => match member {
                        RuntimeValue::Data(Value::Null) => {
                            data_entries.insert(key.clone(), Value::Null);
                        }
                        RuntimeValue::Data(v) => {
                            Color::from_value(v)?;
                            data_entries.insert(key.clone(), v.clone());
                        }
                        other => {
                            return Err(format!(
                                "Invalid color: must be one color, as a string; got a value of class `{}`.",
                                content_of_string(&other.class_name())
                            ));
                        }
                    },
                    _ => unreachable!("unknown style options already checked"),
                }
            }
            let rec = Value::Record(
                flan_data_model::FabricRecord::from_map(data_entries)
                    .expect("validated style keys fit MAX_SYMBOL_LENGTH"),
            );
            Style::from_value(&rec)
        }
        _ => Err("`style` must be a `Record` or a `Null`.".to_string()),
    }
}

/// Renders `value` to text in `df` with template hole `options` (defaulting to
/// `@compact` unless `layout`, `indent`, or `maxLines` is present or `df` is
/// `Fvj1`), matching `TemplateRenderer.#print`.
pub(crate) fn render_value_in_format(
    df: DataFormatKind,
    value: &RuntimeValue,
    options: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<FlanStringAtom, EvalError> {
    let mut all = options.clone();
    let has_layout = all.contains_key(&FlanStringAtom::from("layout"));
    let has_indent = all.contains_key(&FlanStringAtom::from("indent"));
    let has_max_lines = all.contains_key(&FlanStringAtom::from("maxLines"));
    if df != DataFormatKind::Fvj1 && !has_layout && !has_indent && !has_max_lines {
        all.insert(
            FlanStringAtom::from("layout"),
            RuntimeValue::Data(Value::symbol(FlanStringAtom::from("compact"))?),
        );
    }
    let opts = parse_write_options(df, &all)?;
    let (explicit_palette, explicit_width) = parse_explicit_style(&opts, "print")?;
    let renderer = build_standalone_renderer(explicit_palette, explicit_width, "print")?;
    let text = render_formatted_string(df, value, &opts, renderer.as_ref(), None)?;
    Ok(FlanStringAtom::from(text))
}

fn render_formatted_string(
    df: DataFormatKind,
    value: &RuntimeValue,
    opts: &WriteOptions<'_>,
    renderer: Option<&AnsiRenderer>,
    interrupt: Option<&InterruptSource>,
) -> Result<String, EvalError> {
    let stopped = Rc::new(Cell::new(false));
    let mut bounded = BoundedTextSink::new(MAX_STRING_LENGTH, Rc::clone(&stopped), interrupt);
    if let Some(r) = renderer {
        let mut rendering = r.start_rendering(|chunk| bounded.push_str(chunk));
        let mut sink = StoppableSink {
            inner: &mut rendering,
            stopped: Rc::clone(&stopped),
            interrupt,
        };
        emit_value_in_format(df, value, opts, &mut sink)?;
        if !stopped.get() && !interrupt.is_some_and(InterruptSource::is_set) {
            rendering.finish();
        }
    } else {
        emit_value_in_format(df, value, opts, &mut bounded)?;
    }

    if bounded.interrupted || interrupt.is_some_and(InterruptSource::is_set) {
        return Err(EvalError::Interrupted);
    }
    if bounded.overflow {
        return Err(EvalError::Runtime(problem_err(Problem::WrittenTooLong {
            max: BigInt::from(MAX_STRING_LENGTH),
        })));
    }
    Ok(bounded.text)
}

/// The size of a batch of text which is written as it is made. It is the same in the
/// JS (`TextBatcher`).
const INCREMENTAL_BATCH_BYTES: usize = 65_536;

/// Text which is written as it is made, in batches. A batch is as many characters as fit
/// in [`INCREMENTAL_BATCH_BYTES`], and only the last may have fewer. So where one ends
/// depends only on the whole text, and not on the pieces it came in, which are an
/// implementation's own. That matters since a program can find out which of its writes
/// failed, which should be the same in every implementation.
struct IncrementalTextSink<'a> {
    stream: &'a OutputStreamHandle,
    /// The text which is not yet written, less than a batch of it between calls.
    buf: String,
    write_err: Option<EvalError>,
    stopped: Rc<Cell<bool>>,
    interrupt: Option<&'a InterruptSource>,
}

impl<'a> IncrementalTextSink<'a> {
    fn new(
        stream: &'a OutputStreamHandle,
        stopped: Rc<Cell<bool>>,
        interrupt: Option<&'a InterruptSource>,
    ) -> Self {
        Self {
            stream,
            buf: String::new(),
            write_err: None,
            stopped,
            interrupt,
        }
    }

    fn check_interrupt(&mut self) -> bool {
        if self.interrupt.is_some_and(InterruptSource::is_set) {
            if self.write_err.is_none() {
                self.write_err = Some(EvalError::Interrupted);
            }
            self.stopped.set(true);
            self.buf.clear();
            true
        } else {
            false
        }
    }

    fn push_str(&mut self, text: &str) {
        if self.write_err.is_some() || self.check_interrupt() {
            return;
        }
        self.buf.push_str(text);
        if self.buf.len() >= INCREMENTAL_BATCH_BYTES {
            self.write_full_batches();
        }
    }

    /// Writes every whole batch there is in the text which is held.
    fn write_full_batches(&mut self) {
        let mut written = 0;
        while self.buf.len() - written >= INCREMENTAL_BATCH_BYTES {
            let end = self
                .buf
                .floor_char_boundary(written + INCREMENTAL_BATCH_BYTES);
            self.print(written..end);
            if self.write_err.is_some() {
                return;
            }
            written = end;
        }
        self.buf.drain(..written);
    }

    /// Writes a part of the text which is held. If that fails, all of it is dropped.
    fn print(&mut self, part: std::ops::Range<usize>) {
        if let Err(e) = self.stream.print_str(&self.buf.as_bytes()[part]) {
            self.write_err = Some(e);
            self.stopped.set(true);
            self.buf.clear();
        }
    }

    fn flush(&mut self) {
        if self.write_err.is_some() || self.check_interrupt() || self.buf.is_empty() {
            return;
        }
        self.print(0..self.buf.len());
        self.buf.clear();
    }
}

impl OutputSink for IncrementalTextSink<'_> {
    fn emit(&mut self, _kind: SpanKind, text: &str) {
        self.push_str(text);
    }

    fn newline(&mut self, indent: &str) {
        self.push_str("\n");
        self.push_str(indent);
    }

    fn should_stop(&self) -> bool {
        self.stopped.get() || self.interrupt.is_some_and(InterruptSource::is_set)
    }
}

/// Sink that collects non-incremental output while checking [`MAX_STRING_LENGTH`]
/// (in UTF-16 code units) on every chunk so oversized writes halt traversal
/// immediately without allocating past the limit.
struct BoundedTextSink<'a> {
    text: String,
    utf16_units: usize,
    max_units: usize,
    overflow: bool,
    interrupted: bool,
    stopped: Rc<Cell<bool>>,
    interrupt: Option<&'a InterruptSource>,
}

impl<'a> BoundedTextSink<'a> {
    fn new(
        max_units: usize,
        stopped: Rc<Cell<bool>>,
        interrupt: Option<&'a InterruptSource>,
    ) -> Self {
        Self {
            text: String::new(),
            utf16_units: 0,
            max_units,
            overflow: false,
            interrupted: false,
            stopped,
            interrupt,
        }
    }

    fn push_str(&mut self, chunk: &str) {
        if self.overflow || self.interrupted {
            return;
        }
        if self.interrupt.is_some_and(InterruptSource::is_set) {
            self.interrupted = true;
            self.stopped.set(true);
            return;
        }
        let add = wtf8_utf16_len(chunk.as_bytes());
        let next = self.utf16_units.saturating_add(add);
        if next > self.max_units {
            self.overflow = true;
            self.stopped.set(true);
            return;
        }
        self.utf16_units = next;
        self.text.push_str(chunk);
    }
}

impl OutputSink for BoundedTextSink<'_> {
    fn emit(&mut self, _kind: SpanKind, text: &str) {
        self.push_str(text);
    }

    fn newline(&mut self, indent: &str) {
        self.push_str("\n");
        self.push_str(indent);
    }

    fn should_stop(&self) -> bool {
        self.stopped.get() || self.interrupt.is_some_and(InterruptSource::is_set)
    }
}

/// Adapter that exposes an external `stopped` flag through [`OutputSink::should_stop`]
/// for sinks (such as `flan_tty::AnsiRendering`) whose write callbacks latch
/// I/O or length errors.
struct StoppableSink<'a, S: OutputSink> {
    inner: &'a mut S,
    stopped: Rc<Cell<bool>>,
    interrupt: Option<&'a InterruptSource>,
}

impl<S: OutputSink> OutputSink for StoppableSink<'_, S> {
    fn emit(&mut self, kind: SpanKind, text: &str) {
        if !self.should_stop() {
            self.inner.emit(kind, text);
        }
    }

    fn newline(&mut self, indent: &str) {
        if !self.should_stop() {
            self.inner.newline(indent);
        }
    }

    fn should_stop(&self) -> bool {
        self.stopped.get()
            || self.interrupt.is_some_and(InterruptSource::is_set)
            || self.inner.should_stop()
    }
}

fn write_formatted_to_stream(
    df: DataFormatKind,
    stream: &OutputStreamHandle,
    value: &RuntimeValue,
    opts: &WriteOptions<'_>,
    renderer: Option<&AnsiRenderer>,
    interrupt: Option<&InterruptSource>,
) -> Result<(), EvalError> {
    if opts.incremental_writes {
        let stopped = Rc::new(Cell::new(false));
        if let Some(r) = renderer {
            let mut batch = IncrementalTextSink::new(stream, Rc::clone(&stopped), interrupt);
            let res = {
                let mut rendering = r.start_rendering(|chunk| batch.push_str(chunk));
                let mut sink = StoppableSink {
                    inner: &mut rendering,
                    stopped: Rc::clone(&stopped),
                    interrupt,
                };
                let r = emit_value_in_format(df, value, opts, &mut sink);
                if r.is_ok() && !stopped.get() && !interrupt.is_some_and(InterruptSource::is_set) {
                    rendering.finish();
                }
                r
            };
            if res.is_ok() && !stopped.get() && !interrupt.is_some_and(InterruptSource::is_set) {
                batch.push_str("\n");
            }
            batch.flush();
            if let Some(write_err) = batch.write_err {
                return Err(write_err);
            }
            if interrupt.is_some_and(InterruptSource::is_set) {
                return Err(EvalError::Interrupted);
            }
            return res.map_err(EvalError::Runtime);
        }
        let mut sink = IncrementalTextSink::new(stream, stopped, interrupt);
        let res = emit_value_in_format(df, value, opts, &mut sink);
        if res.is_ok() && !sink.should_stop() {
            sink.push_str("\n");
        }
        sink.flush();
        if let Some(write_err) = sink.write_err {
            return Err(write_err);
        }
        if interrupt.is_some_and(InterruptSource::is_set) {
            return Err(EvalError::Interrupted);
        }
        return res.map_err(EvalError::Runtime);
    }

    let mut text = render_formatted_string(df, value, opts, renderer, interrupt)?;
    text.push('\n');
    stream.print_str(text.as_bytes())
}

fn emit_value_in_format(
    df: DataFormatKind,
    value: &RuntimeValue,
    opts: &WriteOptions<'_>,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    match df {
        DataFormatKind::Debug => write_runtime_value_with_indent_step_and_state_and_limits(
            value,
            opts.layout,
            FormatMode::Debug,
            opts.indent,
            opts.state_heap,
            opts.debug_limits,
            sink,
        ),
        DataFormatKind::Fval1 => write_runtime_value_with_indent_step(
            value,
            opts.layout,
            FormatMode::Fval1 {
                prefixed: opts.prefixed,
            },
            opts.indent,
            sink,
        ),
        DataFormatKind::Json | DataFormatKind::Jsonc => {
            if opts.prefixed {
                sink.emit(SpanKind::Prefix, JSONC_PREFIX);
                sink.emit(SpanKind::Whitespace, "\n");
            }
            write_json_value(value, opts.layout, opts.indent, sink)
        }
        DataFormatKind::Fvj1 => write_fvj1_value(value, sink),
        DataFormatKind::FlanCode | DataFormatKind::String => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::rc::Rc;

    use flan_data_model::Value;
    use flan_fval1::{Layout, OutputSink};

    use crate::formats::BoundedTextSink;
    use crate::formats::json::write_json_value;
    use crate::runtime_value::RuntimeValue;

    #[test]
    fn bounded_text_sink_stops_traversal_at_limit_without_allocating_full_output() {
        let big = RuntimeValue::Data(Value::string("a".repeat(200)));
        let arr = RuntimeValue::Data(Value::Array(
            flan_data_model::FabricArray::from_values(vec![
                Value::string("a".repeat(200)),
                Value::string("b".repeat(200)),
                Value::string("c".repeat(200)),
            ])
            .unwrap(),
        ));
        let stopped = Rc::new(Cell::new(false));
        let mut sink = BoundedTextSink::new(250, Rc::clone(&stopped), None);
        write_json_value(&arr, Layout::Compact, 2, &mut sink).unwrap();
        assert!(sink.overflow);
        assert!(sink.should_stop());
        assert!(sink.text.len() <= 250);
        drop(big);
    }
}
