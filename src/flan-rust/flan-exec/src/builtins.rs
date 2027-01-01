//! Built-in `core:` import sources (`core:base`, `core:dataFormats`,
//! `core:errors`, `core:guards`, `core:implementation`, `core:intrinsics`,
//! `core:tty` built-in members, and the naked `core:` namespace) and shared
//! built-in functions, based on the JS implementation's `CoreSources`,
//! `FabricDataFormats`, `FabricErrors`, `FabricGuards`, `FabricImplementation`,
//! and `FabricTty`.

use std::collections::BTreeMap;

use flan_data_model::{
    FabricRecord, MAX_ARRAY_LENGTH, MAX_BLOB_LENGTH, MAX_COMPARE_DEPTH, MAX_INT_BITS,
    MAX_STRING_LENGTH, MAX_SYMBOL_LENGTH, Problem, Value,
};
use flan_fval1::{Layout, MAX_DEPTH};
use flan_tty::{ColorMode, DepthColor, default_palette_record};
use flan_util::{FlanString, FlanStringAtom, list_of, visible_of, visible_of_string};
use num_bigint::BigInt;

use crate::problem_err;
use crate::runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, DataFormatKind, RuntimeValue,
    render_runtime_problem_message, stringify_runtime_debug,
};
use crate::session::EvalError;

/// Guaranteed source expression nesting depth (`FabricImplementation.SOURCE_NESTING_DEPTH`).
const SOURCE_NESTING_DEPTH: u64 = 64;

/// Guaranteed Flan function recursion depth (`FabricImplementation.RECURSION_DEPTH`).
const RECURSION_DEPTH: u64 = 256;

/// FVJ1 guarantee constants matching `Fvj1Guarantees`.
const FVJ1_ARRAY_LENGTH: u64 = 1u64 << 24;
const FVJ1_BLOB_LENGTH: u64 = 1u64 << 24;
const FVJ1_INT_BITS: u64 = 1u64 << 19;
const FVJ1_RECORD_PROPERTIES: u64 = 1u64 << 14;
const FVJ1_STRING_LENGTH: u64 = 1u64 << 24;

/// Maximum safe integer for span `start` and `length` (`2^53 - 1`), matching
/// `FabricErrors.#locationOf`.
const MAX_SAFE_SPAN_INT: u64 = (1u64 << 53) - 1;

/// Returns `true` if `source` is a supported `core:` import source (including
/// `core:` sources provided by embedded system Flan modules such as
/// `core:options` and `core:tty`).
pub(crate) fn is_known_core_source(source: &FlanStringAtom) -> bool {
    let Some(s) = source.as_ascii() else {
        return false;
    };
    let Some(path) = s.strip_prefix("core:") else {
        return false;
    };
    matches!(
        path,
        "" | "base" | "dataFormats" | "errors" | "guards" | "implementation" | "intrinsics" | "tty"
    ) || crate::system_modules::has_embedded_core(path)
}

/// Returns the purely built-in record for a `core:` source path (`"base"`,
/// `"dataFormats"`, `"errors"`, `"guards"`, `"implementation"`,
/// `"intrinsics"`, or the built-in half of `"tty"`), or `None` if `path` has
/// no built-in record (such as `"options"`).
pub(crate) fn builtin_core_record(path: &str) -> Option<RuntimeValue> {
    match path {
        "base" => Some(core_base_record()),
        "dataFormats" => Some(core_data_formats_record()),
        "errors" => Some(core_errors_record()),
        "guards" => Some(core_guards_record()),
        "implementation" => Some(core_implementation_record()),
        "intrinsics" => Some(core_intrinsics_record()),
        "tty" => Some(core_tty_builtin_record()),
        _ => None,
    }
}

/// Looks up a single key on a resolved namespace record (`Data(Record)` or
/// `RuntimeRecord`).
pub(crate) fn lookup_source_binding(
    record: &RuntimeValue,
    key: &FlanStringAtom,
) -> Option<RuntimeValue> {
    match record {
        RuntimeValue::Data(Value::Record(r)) => r.get(key).cloned().map(RuntimeValue::Data),
        RuntimeValue::RuntimeRecord(m) => m.get(key).cloned(),
        _ => None,
    }
}

fn core_base_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    for &cls in BuiltinClass::ALL {
        map.insert(
            FlanStringAtom::from(cls.name()),
            RuntimeValue::Class(ClassObject::Class(cls)),
        );
    }
    RuntimeValue::from_record_map(map).expect("core:base keys fit MAX_SYMBOL_LENGTH")
}

fn core_data_formats_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    for &df in DataFormatKind::ALL {
        map.insert(
            FlanStringAtom::from(df.name()),
            RuntimeValue::DataFormat(df),
        );
    }
    RuntimeValue::from_record_map(map).expect("core:dataFormats keys fit MAX_SYMBOL_LENGTH")
}

fn core_errors_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    map.insert(
        FlanStringAtom::from("locationOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::ErrorsLocationOf),
    );
    map.insert(
        FlanStringAtom::from("messageOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::ErrorsMessageOf),
    );
    RuntimeValue::from_record_map(map).expect("core:errors keys fit MAX_SYMBOL_LENGTH")
}

fn core_guards_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    map.insert(
        FlanStringAtom::from("arrayOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::GuardsArrayOf),
    );
    map.insert(
        FlanStringAtom::from("exact"),
        RuntimeValue::BuiltinFn(BuiltinFn::GuardsExact),
    );
    map.insert(
        FlanStringAtom::from("from"),
        RuntimeValue::BuiltinFn(BuiltinFn::GuardsFrom),
    );
    map.insert(
        FlanStringAtom::from("oneOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::GuardsOneOf),
    );
    map.insert(
        FlanStringAtom::from("union"),
        RuntimeValue::BuiltinFn(BuiltinFn::GuardsUnion),
    );
    RuntimeValue::from_record_map(map).expect("core:guards keys fit MAX_SYMBOL_LENGTH")
}

fn core_implementation_record() -> RuntimeValue {
    let mut build = BTreeMap::new();
    build.insert(FlanStringAtom::from("name"), Value::string("flan-rust"));
    build.insert(
        FlanStringAtom::from("version"),
        Value::string(env!("FLAN_VERSION")),
    );

    let mut fvj1 = BTreeMap::new();
    fvj1.insert(
        FlanStringAtom::from("arrayLength"),
        Value::int(FVJ1_ARRAY_LENGTH),
    );
    fvj1.insert(
        FlanStringAtom::from("blobLength"),
        Value::int(FVJ1_BLOB_LENGTH),
    );
    fvj1.insert(FlanStringAtom::from("intBits"), Value::int(FVJ1_INT_BITS));
    fvj1.insert(FlanStringAtom::from("nestingDepth"), Value::int(MAX_DEPTH));
    fvj1.insert(
        FlanStringAtom::from("recordProperties"),
        Value::int(FVJ1_RECORD_PROPERTIES),
    );
    fvj1.insert(
        FlanStringAtom::from("stringLength"),
        Value::int(FVJ1_STRING_LENGTH),
    );
    fvj1.insert(
        FlanStringAtom::from("symbolLength"),
        Value::int(MAX_SYMBOL_LENGTH),
    );

    let mut limits = BTreeMap::new();
    limits.insert(
        FlanStringAtom::from("arrayLength"),
        Value::int(MAX_ARRAY_LENGTH),
    );
    limits.insert(
        FlanStringAtom::from("blobLength"),
        Value::int(MAX_BLOB_LENGTH),
    );
    limits.insert(
        FlanStringAtom::from("comparisonDepth"),
        Value::int(MAX_COMPARE_DEPTH),
    );
    limits.insert(
        FlanStringAtom::from("fvj1"),
        Value::Record(FabricRecord::from_map(fvj1).expect("fvj1 keys fit MAX_SYMBOL_LENGTH")),
    );
    limits.insert(FlanStringAtom::from("intBits"), Value::int(MAX_INT_BITS));
    limits.insert(FlanStringAtom::from("nestingDepth"), Value::int(MAX_DEPTH));
    limits.insert(
        FlanStringAtom::from("recursionDepth"),
        Value::int(RECURSION_DEPTH),
    );
    limits.insert(
        FlanStringAtom::from("sourceNestingDepth"),
        Value::int(SOURCE_NESTING_DEPTH),
    );
    limits.insert(
        FlanStringAtom::from("stringLength"),
        Value::int(MAX_STRING_LENGTH),
    );
    limits.insert(
        FlanStringAtom::from("symbolLength"),
        Value::int(MAX_SYMBOL_LENGTH),
    );

    let mut root = BTreeMap::new();
    root.insert(
        FlanStringAtom::from("build"),
        Value::Record(FabricRecord::from_map(build).expect("build keys fit MAX_SYMBOL_LENGTH")),
    );
    root.insert(
        FlanStringAtom::from("limits"),
        Value::Record(FabricRecord::from_map(limits).expect("limits keys fit MAX_SYMBOL_LENGTH")),
    );
    RuntimeValue::Data(Value::Record(
        FabricRecord::from_map(root).expect("implementation keys fit MAX_SYMBOL_LENGTH"),
    ))
}

fn core_intrinsics_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    map.insert(
        FlanStringAtom::from("intrinsics"),
        RuntimeValue::standard_intrinsics(),
    );
    RuntimeValue::from_record_map(map).expect("core:intrinsics keys fit MAX_SYMBOL_LENGTH")
}

/// Builds the built-in part of the `core:tty` record (`defaultPalettes` and
/// `modeOf`). `overlayPalette` and `resolvePalette` are merged from the
/// embedded `src/flan-system/core/tty.flan` module.
pub(crate) fn core_tty_builtin_record() -> RuntimeValue {
    let mut palettes = BTreeMap::new();
    palettes.insert(
        FlanStringAtom::from("dark"),
        default_palette_record(ColorMode::Dark),
    );
    palettes.insert(
        FlanStringAtom::from("light"),
        default_palette_record(ColorMode::Light),
    );
    let default_palettes = RuntimeValue::Data(Value::Record(
        FabricRecord::from_map(palettes).expect("palette keys fit MAX_SYMBOL_LENGTH"),
    ));

    let mut map = BTreeMap::new();
    map.insert(FlanStringAtom::from("defaultPalettes"), default_palettes);
    map.insert(
        FlanStringAtom::from("modeOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::TtyModeOf),
    );
    RuntimeValue::from_record_map(map).expect("core:tty keys fit MAX_SYMBOL_LENGTH")
}

// ---------------------------------------------------------------------------
// Built-in function dispatch (`core:errors`, `core:tty`)
// ---------------------------------------------------------------------------

fn fn_check_no_keywords(
    name: &'static str,
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<(), EvalError> {
    if !keywords.is_empty() {
        return Err(EvalError::Runtime(problem_err(Problem::KeywordUnknown {
            callee: FlanStringAtom::from("function"),
            name: Some(FlanStringAtom::from(name)),
            keys: keywords.keys().cloned().collect(),
        })));
    }
    Ok(())
}

fn fn_check_arity(
    name: &'static str,
    min: usize,
    max: usize,
    actual: usize,
) -> Result<(), EvalError> {
    if actual < min || actual > max {
        return Err(EvalError::Runtime(problem_err(Problem::ArgCount {
            callee: FlanStringAtom::from("function"),
            name: Some(FlanStringAtom::from(name)),
            min: BigInt::from(min),
            max: Some(BigInt::from(max)),
            actual: BigInt::from(actual),
        })));
    }
    Ok(())
}

fn fn_arg_class(
    name: &'static str,
    index: usize,
    expected: &[&'static str],
    actual: &RuntimeValue,
) -> EvalError {
    EvalError::Runtime(problem_err(Problem::ArgWrongClass {
        callee: FlanStringAtom::from("function"),
        name: FlanStringAtom::from(name),
        index: BigInt::from(index),
        expected: expected.iter().map(|&s| FlanStringAtom::from(s)).collect(),
        class_name: actual.class_name(),
    }))
}

fn fn_arg_not_well_formed(
    name: &'static str,
    index: usize,
    expected: &'static str,
    why: impl Into<String>,
) -> EvalError {
    EvalError::Runtime(problem_err(Problem::ArgNotWellFormed {
        callee: FlanStringAtom::from("function"),
        name: FlanStringAtom::from(name),
        index: BigInt::from(index),
        expected: FlanStringAtom::from(expected),
        why: FlanStringAtom::from(why.into()),
    }))
}

/// Calls one of the built-in shared functions from `core:errors` or `core:tty`.
pub(crate) fn call_builtin_fn(
    func: BuiltinFn,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    let name = func.name();
    let (min, max) = match func {
        BuiltinFn::ErrorsMessageOf | BuiltinFn::TtyModeOf => (1, 1),
        BuiltinFn::ErrorsLocationOf => (1, 2),
        BuiltinFn::GuardsArrayOf
        | BuiltinFn::GuardsExact
        | BuiltinFn::GuardsFrom
        | BuiltinFn::GuardsOneOf
        | BuiltinFn::GuardsUnion => unreachable!("core:guards constructors run in Vm"),
    };
    fn_check_arity(name, min, max, args.len())?;
    fn_check_no_keywords(name, keywords)?;
    match func {
        BuiltinFn::ErrorsMessageOf => call_errors_message_of(&args[0]),
        BuiltinFn::ErrorsLocationOf => call_errors_location_of(&args[0], args.get(1)),
        BuiltinFn::TtyModeOf => call_tty_mode_of(&args[0]),
        BuiltinFn::GuardsArrayOf
        | BuiltinFn::GuardsExact
        | BuiltinFn::GuardsFrom
        | BuiltinFn::GuardsOneOf
        | BuiltinFn::GuardsUnion => unreachable!("core:guards constructors run in Vm"),
    }
}

/// Renders a problem pickle's message (`FabricError.messageOf`).
pub(crate) fn problem_message_of(problem: &RuntimeValue) -> Result<FlanStringAtom, EvalError> {
    match problem {
        RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_) => {
            if let Some(msg) = render_runtime_problem_message(problem) {
                return Ok(msg);
            }
            let compact = stringify_runtime_debug(problem, Layout::Compact)?;
            Ok(FlanStringAtom::from(visible_of(&compact)))
        }
        _ => Err(fn_arg_class("messageOf", 1, &["Pickle"], problem)),
    }
}

fn call_errors_message_of(arg: &RuntimeValue) -> Result<Option<RuntimeValue>, EvalError> {
    let target = match arg {
        RuntimeValue::Error(err) => &err.problem,
        other => other,
    };
    let msg = problem_message_of(target)?;
    Ok(Some(RuntimeValue::Data(Value::string(msg))))
}

fn position_in_string(text: &FlanString, index: usize) -> (usize, usize) {
    let mut line = 1usize;
    let mut column = 1usize;
    let mut prev = 0u32;
    for (count, cp) in text.code_points().enumerate() {
        if count == index {
            break;
        }
        if cp == b'\n' as u32 && prev == b'\r' as u32 {
            // Second half of `\r\n`.
        } else if cp == b'\n' as u32 || cp == b'\r' as u32 {
            line += 1;
            column = 1;
        } else {
            column += 1;
        }
        prev = cp;
    }
    (line, column)
}

fn call_errors_location_of(
    span_arg: &RuntimeValue,
    text_arg: Option<&RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    let name = "locationOf";
    let is_error = matches!(span_arg, RuntimeValue::Error(_));
    if !is_error
        && !matches!(
            span_arg,
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
        )
    {
        return Err(fn_arg_class(name, 1, &["Record"], span_arg));
    }
    let text_val = match text_arg {
        None => None,
        Some(RuntimeValue::Data(Value::String(s))) => Some(s),
        Some(other) => return Err(fn_arg_class(name, 2, &["String"], other)),
    };

    let (path, start, length) = if let RuntimeValue::Error(err) = span_arg {
        match err.report_frame_span() {
            Some(sp) => (sp.path, sp.start, sp.length),
            None => (None, None, None),
        }
    } else {
        let lookup_field = |key: &str| -> Option<RuntimeValue> {
            let k = FlanStringAtom::from(key);
            match span_arg {
                RuntimeValue::Data(Value::Record(r)) => r.get(&k).cloned().map(RuntimeValue::Data),
                RuntimeValue::RuntimeRecord(m) => m.get(&k).cloned(),
                _ => None,
            }
        };
        let parse_span_int = |key: &str| -> Result<Option<u64>, EvalError> {
            let Some(val) = lookup_field(key) else {
                return Ok(None);
            };
            let RuntimeValue::Data(Value::Int(ref n)) = val else {
                return Err(fn_arg_not_well_formed(
                    name,
                    1,
                    "a span record",
                    format!("`{key}` must be an `int`, not negative."),
                ));
            };
            let bi = n.as_bigint();
            if bi.sign() == num_bigint::Sign::Minus {
                return Err(fn_arg_not_well_formed(
                    name,
                    1,
                    "a span record",
                    format!("`{key}` must be an `int`, not negative."),
                ));
            }
            let max_safe = BigInt::from(MAX_SAFE_SPAN_INT);
            if bi > &max_safe {
                return Err(fn_arg_not_well_formed(
                    name,
                    1,
                    "a span record",
                    format!("`{key}` too large: more than {MAX_SAFE_SPAN_INT}."),
                ));
            }
            Ok(Some(u64::try_from(bi).expect("it's checked just above")))
        };

        let start = parse_span_int("start")?;
        let length = parse_span_int("length")?;
        let path = match lookup_field("path") {
            None => None,
            Some(RuntimeValue::Data(Value::String(s))) => Some(s.into()),
            Some(_) => {
                return Err(fn_arg_not_well_formed(
                    name,
                    1,
                    "a span record",
                    "`path` must be a `string`.",
                ));
            }
        };
        (path, start, length)
    };

    let where_str = path.as_ref().map(|path| visible_of_string(path));
    let prefix = where_str.as_deref().unwrap_or("");
    let len = length.unwrap_or(0);

    let formatted = match (text_val, start) {
        (None, None) => where_str,
        (None, Some(s)) => {
            if len > 0 {
                Some(format!("{prefix}@{s}+{len}"))
            } else {
                Some(format!("{prefix}@{s}"))
            }
        }
        (Some(_), None) => where_str,
        (Some(text), Some(s)) => {
            // What is past the end of the text is at its end.
            let position_of =
                |index: u64| position_in_string(text, usize::try_from(index).unwrap_or(usize::MAX));
            let (sl, sc) = position_of(s);
            let at = format!("{sl}:{sc}");
            let head = match &where_str {
                None => at,
                Some(w) => format!("{w}:{at}"),
            };
            if len <= 1 {
                Some(head)
            } else {
                let (el, ec) = position_of(s + len - 1);
                if el == sl {
                    Some(format!("{head}-{ec}"))
                } else {
                    Some(format!("{head}-{el}:{ec}"))
                }
            }
        }
    };

    Ok(formatted.map(|s| RuntimeValue::Data(Value::string(s))))
}

fn call_tty_mode_of(arg: &RuntimeValue) -> Result<Option<RuntimeValue>, EvalError> {
    let name = "modeOf";
    let mode = match arg {
        RuntimeValue::Data(v @ (Value::String(_) | Value::Record(_))) => {
            let dc = DepthColor::from_value(v)
                .map_err(|why| fn_arg_not_well_formed(name, 1, "a color", why))?;
            dc.rgb().color_mode()
        }
        RuntimeValue::RuntimeRecord(m) => {
            let why = check_runtime_depth_color_error(m);
            return Err(fn_arg_not_well_formed(name, 1, "a color", why));
        }
        other => return Err(fn_arg_class(name, 1, &["String", "Record"], other)),
    };
    let sym = match mode {
        ColorMode::Light => "light",
        ColorMode::Dark => "dark",
    };
    Ok(Some(RuntimeValue::Data(
        Value::symbol(sym).expect("mode symbol fits MAX_SYMBOL_LENGTH"),
    )))
}

fn check_runtime_depth_color_error(m: &BTreeMap<FlanStringAtom, RuntimeValue>) -> String {
    let unknown: Vec<&FlanStringAtom> = m
        .keys()
        .filter(|k| !matches!(k.as_ascii(), Some("ansi16" | "xterm256" | "rgb")))
        .collect();
    if !unknown.is_empty() {
        let noun = if unknown.len() == 1 {
            "depth"
        } else {
            "depths"
        };
        return format!(
            "Invalid color: unknown {noun} {}.",
            list_of(&unknown, "and")
        );
    }
    for (k, v) in m {
        let member_val = match v {
            RuntimeValue::Data(dv) => Some(dv),
            _ => None,
        };
        match k.as_ascii() {
            Some("ansi16") => {
                if !matches!(
                    member_val,
                    Some(Value::String(s))
                        if s.to_atom().as_ascii().and_then(flan_tty::Color::parse)
                            .is_some_and(|c| matches!(c, flan_tty::Color::Ansi16(_)))
                ) {
                    return "Invalid color: `ansi16` must be a standard color name.".to_string();
                }
            }
            Some("xterm256") => {
                if !matches!(
                    member_val,
                    Some(Value::String(s))
                        if s.to_atom().as_ascii().and_then(flan_tty::Color::parse)
                            .is_some_and(|c| matches!(c, flan_tty::Color::Xterm256(_)))
                ) {
                    return "Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`.".to_string();
                }
            }
            Some("rgb") => {
                if !matches!(
                    member_val,
                    Some(Value::String(s))
                        if s.to_atom().as_ascii().and_then(flan_tty::Color::parse)
                            .is_some_and(|c| matches!(c, flan_tty::Color::Rgb(_)))
                ) {
                    return "Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits).".to_string();
                }
            }
            _ => unreachable!("unknown depths already checked"),
        }
    }
    "Invalid color: no depth given.".to_string()
}
