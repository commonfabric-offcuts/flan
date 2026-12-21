//! Built-in `core:` import sources (`core:base`, `core:dataFormats`,
//! `core:errors`, `core:implementation`, `core:intrinsics`, `core:tty`,
//! `core:`), built-in host functions, `DataFormat` `.parse`/`.write`, `Error`
//! stack validation, and template interpolation helpers.

use std::collections::BTreeMap;
use std::sync::Arc;

use flan_data_model::{
    ArrayItem, FabricRecord, MAX_ARRAY_LENGTH, MAX_COMPARE_DEPTH, MAX_INT_BITS, MAX_SYMBOL_LENGTH,
    Problem, RuntimeError, Value, render_problem_message,
};
use flan_fval1::{FormatMode, Layout, OutputSink, SpanKind, SyntaxLocation, TextSink, parse_value};
use flan_parse::{CookEscapeError, cook_string_escapes};
use flan_tty::{
    AnsiRenderer, Color, ColorDepth, ColorMode, DepthColor, Palette, PaletteKey, RenderWidth,
    Style, check_palette_record, default_palette_record, resolve_palette_record,
};
use flan_util::{
    Span, Wtf8Buf, Wtf8String, content_of_wtf8, format_span_location, visible_of, visible_of_wtf8,
};
use num_bigint::{BigInt, Sign};

use crate::eval::EvalError;
use crate::runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, DataFormatKind, ErrorObject, FunctionImpl,
    FunctionObject, PURE_INTRINSICS_ID, RuntimeValue, stringify_runtime_debug,
    stringify_runtime_fval1, write_runtime_value_with_indent,
};

/// Maximum UTF-16 code units allowed in a Flan string (`StringUtil.MAX_LENGTH`).
pub(crate) const MAX_TEXT_LENGTH: usize = 16_777_216;

const MAX_SAFE_INT: u64 = (1u64 << 53) - 1;

/// Resolves a `core:<path>` import source to its namespace record, or `None` if
/// unknown.
pub(crate) fn resolve_core_source(path: &str, _intrinsics: &RuntimeValue) -> Option<RuntimeValue> {
    let pure_intrinsics = RuntimeValue::Intrinsics(PURE_INTRINSICS_ID);
    match path {
        "base" => Some(core_base_record()),
        "dataFormats" => Some(core_data_formats_record()),
        "errors" => Some(core_errors_record()),
        "implementation" => Some(core_implementation_record()),
        "tty" => Some(core_tty_record()),
        "intrinsics" => {
            let mut map = BTreeMap::new();
            map.insert(Wtf8String::from("intrinsics"), pure_intrinsics);
            Some(RuntimeValue::from_record_map(map).expect("intrinsics key fits"))
        }
        "" => {
            let mut map = BTreeMap::new();
            map.insert(Wtf8String::from("base"), core_base_record());
            map.insert(Wtf8String::from("dataFormats"), core_data_formats_record());
            map.insert(Wtf8String::from("errors"), core_errors_record());
            map.insert(
                Wtf8String::from("implementation"),
                core_implementation_record(),
            );
            let mut intr_rec = BTreeMap::new();
            intr_rec.insert(Wtf8String::from("intrinsics"), pure_intrinsics);
            map.insert(
                Wtf8String::from("intrinsics"),
                RuntimeValue::from_record_map(intr_rec).expect("intrinsics key fits"),
            );
            map.insert(Wtf8String::from("tty"), core_tty_record());
            Some(RuntimeValue::from_record_map(map).expect("core: keys fit"))
        }
        _ => None,
    }
}

fn make_builtin_fn(func: BuiltinFn) -> RuntimeValue {
    RuntimeValue::Function(Arc::new(FunctionObject {
        iota: func.iota(),
        imp: FunctionImpl::Builtin(func),
    }))
}

fn core_base_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    for &cls in BuiltinClass::CORE_BASE {
        map.insert(
            Wtf8String::from(cls.name()),
            RuntimeValue::Class(ClassObject::Class(cls)),
        );
    }
    RuntimeValue::from_record_map(map).expect("core:base keys fit")
}

fn core_data_formats_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    for &df in DataFormatKind::ALL {
        map.insert(Wtf8String::from(df.name()), RuntimeValue::DataFormat(df));
    }
    RuntimeValue::from_record_map(map).expect("core:dataFormats keys fit")
}

fn core_errors_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    map.insert(
        Wtf8String::from("locationOf"),
        make_builtin_fn(BuiltinFn::ErrorsLocationOf),
    );
    map.insert(
        Wtf8String::from("messageOf"),
        make_builtin_fn(BuiltinFn::ErrorsMessageOf),
    );
    RuntimeValue::from_record_map(map).expect("core:errors keys fit")
}

fn core_implementation_record() -> RuntimeValue {
    let mut build = BTreeMap::new();
    build.insert(Wtf8String::from("name"), Value::string("flan-rust"));
    build.insert(
        Wtf8String::from("version"),
        Value::string(env!("CARGO_PKG_VERSION")),
    );

    let mut fvj1 = BTreeMap::new();
    fvj1.insert(Wtf8String::from("arrayLength"), Value::int(65_536));
    fvj1.insert(Wtf8String::from("blobLength"), Value::int(16_777_216));
    fvj1.insert(Wtf8String::from("intBits"), Value::int(65_536));
    fvj1.insert(Wtf8String::from("nestingDepth"), Value::int(256));
    fvj1.insert(Wtf8String::from("recordProperties"), Value::int(65_536));
    fvj1.insert(Wtf8String::from("stringLength"), Value::int(16_777_216));
    fvj1.insert(Wtf8String::from("symbolLength"), Value::int(1024));

    let mut limits = BTreeMap::new();
    limits.insert(
        Wtf8String::from("arrayLength"),
        Value::int(MAX_ARRAY_LENGTH),
    );
    limits.insert(
        Wtf8String::from("comparisonDepth"),
        Value::int(MAX_COMPARE_DEPTH),
    );
    limits.insert(
        Wtf8String::from("fvj1"),
        Value::Record(FabricRecord::from_map(fvj1).expect("fvj1 limit keys fit")),
    );
    limits.insert(Wtf8String::from("intBits"), Value::int(MAX_INT_BITS));
    limits.insert(
        Wtf8String::from("nestingDepth"),
        Value::int(flan_fval1::MAX_DEPTH),
    );
    limits.insert(Wtf8String::from("recursionDepth"), Value::int(256));
    limits.insert(Wtf8String::from("sourceNestingDepth"), Value::int(64));
    limits.insert(
        Wtf8String::from("stringLength"),
        Value::int(MAX_TEXT_LENGTH),
    );
    limits.insert(
        Wtf8String::from("symbolLength"),
        Value::int(MAX_SYMBOL_LENGTH),
    );

    let mut map = BTreeMap::new();
    map.insert(
        Wtf8String::from("build"),
        Value::Record(FabricRecord::from_map(build).expect("build keys fit")),
    );
    map.insert(
        Wtf8String::from("limits"),
        Value::Record(FabricRecord::from_map(limits).expect("limits keys fit")),
    );
    RuntimeValue::Data(Value::Record(
        FabricRecord::from_map(map).expect("implementation keys fit"),
    ))
}

fn core_tty_record() -> RuntimeValue {
    let mut palettes = BTreeMap::new();
    palettes.insert(
        Wtf8String::from("dark"),
        default_palette_record(ColorMode::Dark),
    );
    palettes.insert(
        Wtf8String::from("light"),
        default_palette_record(ColorMode::Light),
    );
    let default_palettes = RuntimeValue::Data(Value::Record(
        FabricRecord::from_map(palettes).expect("defaultPalettes keys fit"),
    ));

    let mut map = BTreeMap::new();
    map.insert(Wtf8String::from("defaultPalettes"), default_palettes);
    map.insert(
        Wtf8String::from("modeOf"),
        make_builtin_fn(BuiltinFn::TtyModeOf),
    );
    map.insert(
        Wtf8String::from("overlayPalette"),
        make_builtin_fn(BuiltinFn::TtyOverlayPalette),
    );
    map.insert(
        Wtf8String::from("resolvePalette"),
        make_builtin_fn(BuiltinFn::TtyResolvePalette),
    );
    RuntimeValue::from_record_map(map).expect("core:tty keys fit")
}

/// Renders a problem pickle (data or runtime) to its error message string
/// (`FabricError.messageOf`).
pub(crate) fn error_message_of_problem(problem: &RuntimeValue) -> String {
    if let RuntimeValue::Data(Value::Pickle(p)) = problem
        && let Some(msg) = render_problem_message(p)
    {
        return msg
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| visible_of_wtf8(&msg));
    }
    let debug = stringify_runtime_debug(problem, Layout::Compact)
        .unwrap_or_else(|_| "#Pickle(?)".to_string());
    visible_of(&debug)
}

/// Calls a built-in host function from `core:errors` or `core:tty`.
pub(crate) fn call_builtin_fn(
    func: BuiltinFn,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    let fn_name = Wtf8String::from(func.name());
    if let Some(first_key) = keywords.keys().next() {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::KeywordUnknown {
                callee: Wtf8String::from("function"),
                name: Some(fn_name),
                key: first_key.clone(),
            },
        )));
    }

    let check_arity = |min: usize, max: usize| -> Result<(), EvalError> {
        if args.len() < min || args.len() > max {
            return Err(EvalError::Runtime(RuntimeError::new(Problem::ArgCount {
                callee: Wtf8String::from("function"),
                name: Some(fn_name.clone()),
                min: BigInt::from(min),
                max: Some(BigInt::from(max)),
                actual: BigInt::from(args.len()),
            })));
        }
        Ok(())
    };

    match func {
        BuiltinFn::ErrorsMessageOf => {
            check_arity(1, 1)?;
            let problem = match &args[0] {
                RuntimeValue::Error(err) => &err.problem,
                RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_) => &args[0],
                other => {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::ArgWrongClass {
                            callee: Wtf8String::from("function"),
                            name: fn_name,
                            index: BigInt::from(1),
                            expected: vec![Wtf8String::from("Pickle")],
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        },
                    )));
                }
            };
            Ok(Some(RuntimeValue::Data(Value::string(
                error_message_of_problem(problem),
            ))))
        }
        BuiltinFn::ErrorsLocationOf => {
            check_arity(1, 2)?;
            let span_rec = match &args[0] {
                RuntimeValue::Data(Value::Record(rec)) => rec,
                RuntimeValue::RuntimeRecord(map) => {
                    // Validate fields even if runtime record contains objects.
                    return eval_location_of_runtime_record(map, args.get(1));
                }
                other => {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::ArgWrongClass {
                            callee: Wtf8String::from("function"),
                            name: fn_name,
                            index: BigInt::from(1),
                            expected: vec![Wtf8String::from("Record")],
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        },
                    )));
                }
            };
            let text_str = match args.get(1) {
                None => None,
                Some(RuntimeValue::Data(Value::String(s))) => Some(s.clone()),
                Some(other) => {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::ArgWrongClass {
                            callee: Wtf8String::from("function"),
                            name: fn_name,
                            index: BigInt::from(2),
                            expected: vec![Wtf8String::from("String")],
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        },
                    )));
                }
            };
            let mut span = Span::default();
            for key in ["start", "length"] {
                if let Some(v) = span_rec.get(&Wtf8String::from(key)) {
                    let Value::Int(n) = v else {
                        return Err(location_bad_span(key, false));
                    };
                    let Ok(num) = u64::try_from(n.as_bigint()) else {
                        return Err(location_bad_span(key, false));
                    };
                    if num > MAX_SAFE_INT {
                        return Err(location_bad_span(key, false));
                    }
                    let u = num as usize;
                    if key == "start" {
                        span.start = Some(u);
                    } else {
                        span.length = Some(u);
                    }
                }
            }
            if let Some(p) = span_rec.get(&Wtf8String::from("path")) {
                let Value::String(ps) = p else {
                    return Err(location_bad_span("path", true));
                };
                span.path = Some(
                    ps.as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| visible_of_wtf8(ps)),
                );
            }
            let text_owned = text_str.as_ref().map(|s| {
                s.as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| visible_of_wtf8(s))
            });
            let loc = format_span_location(text_owned.as_deref(), None, &span);
            Ok(loc.map(|s| RuntimeValue::Data(Value::string(s))))
        }
        BuiltinFn::TtyModeOf => {
            check_arity(1, 1)?;
            let val = match &args[0] {
                RuntimeValue::Data(v @ (Value::String(_) | Value::Record(_))) => v,
                RuntimeValue::RuntimeRecord(map) => {
                    // Validate entries in key order so a valid depth before an
                    // object-valued depth reports the offending key's error.
                    for (k, v) in map.iter() {
                        let parsed = match v {
                            RuntimeValue::Data(Value::String(s)) => {
                                s.as_str().and_then(Color::parse)
                            }
                            _ => None,
                        };
                        match k.as_str() {
                            Some("ansi16") => {
                                if !matches!(parsed, Some(Color::Ansi16(_))) {
                                    return Err(tty_mode_of_problem(
                                        "Invalid color: `ansi16` must be a standard color name.",
                                    ));
                                }
                            }
                            Some("xterm256") => {
                                if !matches!(parsed, Some(Color::Xterm256(_))) {
                                    return Err(tty_mode_of_problem(
                                        "Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`.",
                                    ));
                                }
                            }
                            Some("rgb") => {
                                if !matches!(parsed, Some(Color::Rgb(_))) {
                                    return Err(tty_mode_of_problem(
                                        "Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits).",
                                    ));
                                }
                            }
                            _ => {
                                return Err(tty_mode_of_problem(&format!(
                                    "Invalid color: unknown depth `{}`.",
                                    content_of_wtf8(k)
                                )));
                            }
                        }
                    }
                    return Err(tty_mode_of_problem("Invalid color: no depth given."));
                }
                other => {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::ArgWrongClass {
                            callee: Wtf8String::from("function"),
                            name: fn_name,
                            index: BigInt::from(1),
                            expected: vec![Wtf8String::from("String"), Wtf8String::from("Record")],
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        },
                    )));
                }
            };
            let mode = DepthColor::from_value(val)
                .map(|c| c.rgb().color_mode())
                .map_err(|why| tty_mode_of_problem(&why))?;
            let sym = match mode {
                ColorMode::Light => "light",
                ColorMode::Dark => "dark",
            };
            Ok(Some(RuntimeValue::Data(
                Value::symbol(sym).expect("mode symbol fits"),
            )))
        }
        BuiltinFn::TtyResolvePalette => {
            check_arity(2, 2)?;
            let palette_val = check_tty_palette_arg(&fn_name, 1, &args[0])?;
            let depth = match &args[1] {
                RuntimeValue::Data(Value::Symbol(s)) => match s.as_str() {
                    Some("ansi16") => ColorDepth::Ansi16,
                    Some("xterm256") => ColorDepth::Xterm256,
                    Some("rgb") => ColorDepth::Rgb,
                    _ => {
                        let shown = format!(
                            "`{}`",
                            stringify_runtime_debug(&args[1], Layout::Compact)
                                .unwrap_or_else(|_| "@?".to_string())
                        );
                        return Err(EvalError::Runtime(RuntimeError::new(
                            Problem::ArgWrongValue {
                                callee: Wtf8String::from("function"),
                                name: fn_name,
                                index: BigInt::from(2),
                                expected: Wtf8String::from("`@ansi16`, `@xterm256`, or `@rgb`"),
                                actual: Wtf8String::from(shown),
                            },
                        )));
                    }
                },
                other => {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::ArgWrongClass {
                            callee: Wtf8String::from("function"),
                            name: fn_name,
                            index: BigInt::from(2),
                            expected: vec![Wtf8String::from("Symbol")],
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        },
                    )));
                }
            };
            let resolved = resolve_palette_record(&palette_val, depth).map_err(|why| {
                EvalError::Runtime(RuntimeError::new(Problem::ArgNotWellFormed {
                    callee: Wtf8String::from("function"),
                    name: fn_name,
                    index: BigInt::from(1),
                    expected: Wtf8String::from("a palette record"),
                    why: Wtf8String::from(why),
                }))
            })?;
            Ok(Some(RuntimeValue::Data(resolved)))
        }
        BuiltinFn::TtyOverlayPalette => {
            check_arity(2, 2)?;
            let pal = check_tty_palette_arg(&fn_name, 1, &args[0])?;
            let over = check_tty_palette_arg(&fn_name, 2, &args[1])?;
            let combined = overlay_palette_records(&pal, &over).map_err(|why| {
                EvalError::Runtime(RuntimeError::new(Problem::ArgNotWellFormed {
                    callee: Wtf8String::from("function"),
                    name: fn_name,
                    index: BigInt::from(1),
                    expected: Wtf8String::from("a palette record"),
                    why: Wtf8String::from(why),
                }))
            })?;
            Ok(Some(RuntimeValue::Data(combined)))
        }
    }
}

fn overlay_palette_records(palette: &Value, overrides: &Value) -> Result<Value, String> {
    check_palette_record(palette)?;
    check_palette_record(overrides)?;

    let Value::Record(base_rec) = palette else {
        unreachable!()
    };
    let Value::Record(over_rec) = overrides else {
        unreachable!()
    };

    let mut result: BTreeMap<Wtf8String, Value> = base_rec
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    for (name, style) in over_rec.iter() {
        if matches!(style, Value::Null) {
            result.remove(name);
            continue;
        }
        let Value::Record(over_style) = style else {
            unreachable!("validated by check_palette_record")
        };
        let mut props: BTreeMap<Wtf8String, Value> = match result.get(name) {
            Some(Value::Record(under)) => {
                under.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
            }
            _ => BTreeMap::new(),
        };
        for (k, v) in over_style.iter() {
            if matches!(v, Value::Null) {
                props.remove(k);
            } else {
                props.insert(k.clone(), v.clone());
            }
        }
        result.insert(
            name.clone(),
            Value::Record(FabricRecord::from_map(props).expect("valid style keys")),
        );
    }

    Ok(Value::Record(
        FabricRecord::from_map(result).expect("valid palette keys"),
    ))
}

fn location_bad_span(key: &str, is_path: bool) -> EvalError {
    let why = if is_path {
        "`path` must be a `string`.".to_string()
    } else {
        format!("`{key}` must be an `int`, not negative.")
    };
    EvalError::Runtime(RuntimeError::new(Problem::ArgNotWellFormed {
        callee: Wtf8String::from("function"),
        name: Wtf8String::from("locationOf"),
        index: BigInt::from(1),
        expected: Wtf8String::from("a span record"),
        why: Wtf8String::from(why),
    }))
}

fn eval_location_of_runtime_record(
    map: &BTreeMap<Wtf8String, RuntimeValue>,
    text_arg: Option<&RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    let text_str = match text_arg {
        None => None,
        Some(RuntimeValue::Data(Value::String(s))) => Some(s.clone()),
        Some(other) => {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongClass {
                    callee: Wtf8String::from("function"),
                    name: Wtf8String::from("locationOf"),
                    index: BigInt::from(2),
                    expected: vec![Wtf8String::from("String")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                },
            )));
        }
    };
    let mut span = Span::default();
    for key in ["start", "length"] {
        if let Some(v) = map.get(&Wtf8String::from(key)) {
            let RuntimeValue::Data(Value::Int(n)) = v else {
                return Err(location_bad_span(key, false));
            };
            let Ok(num) = u64::try_from(n.as_bigint()) else {
                return Err(location_bad_span(key, false));
            };
            if num > MAX_SAFE_INT {
                return Err(location_bad_span(key, false));
            }
            if key == "start" {
                span.start = Some(num as usize);
            } else {
                span.length = Some(num as usize);
            }
        }
    }
    if let Some(p) = map.get(&Wtf8String::from("path")) {
        let RuntimeValue::Data(Value::String(ps)) = p else {
            return Err(location_bad_span("path", true));
        };
        span.path = Some(
            ps.as_str()
                .map(str::to_string)
                .unwrap_or_else(|| visible_of_wtf8(ps)),
        );
    }
    let text_owned = text_str.as_ref().map(|s| {
        s.as_str()
            .map(str::to_string)
            .unwrap_or_else(|| visible_of_wtf8(s))
    });
    Ok(format_span_location(text_owned.as_deref(), None, &span)
        .map(|s| RuntimeValue::Data(Value::string(s))))
}

fn tty_mode_of_problem(why: &str) -> EvalError {
    EvalError::Runtime(RuntimeError::new(Problem::ArgNotWellFormed {
        callee: Wtf8String::from("function"),
        name: Wtf8String::from("modeOf"),
        index: BigInt::from(1),
        expected: Wtf8String::from("a color"),
        why: Wtf8String::from(why),
    }))
}

fn check_tty_palette_arg(
    fn_name: &Wtf8String,
    index: usize,
    val: &RuntimeValue,
) -> Result<Value, EvalError> {
    match val {
        RuntimeValue::Data(v @ Value::Record(_)) => {
            flan_tty::check_palette_record(v).map_err(|why| {
                EvalError::Runtime(RuntimeError::new(Problem::ArgNotWellFormed {
                    callee: Wtf8String::from("function"),
                    name: fn_name.clone(),
                    index: BigInt::from(index),
                    expected: Wtf8String::from("a palette record"),
                    why: Wtf8String::from(why),
                }))
            })?;
            Ok(v.clone())
        }
        RuntimeValue::RuntimeRecord(map) => {
            // Walk in the exact `tty.flan` checkPalette order (colors, then styles, then keys)
            // so even non-data objects inside a palette record produce exact errors.
            for style in map.values() {
                if let RuntimeValue::RuntimeRecord(smap) = style {
                    for (k, v) in smap.iter() {
                        if matches!(k.as_str(), Some("color" | "background"))
                            && !matches!(v, RuntimeValue::Data(Value::Null))
                        {
                            if let RuntimeValue::Data(dv) = v {
                                DepthColor::from_value(dv).map_err(|why| {
                                    EvalError::Runtime(RuntimeError::new(
                                        Problem::ArgNotWellFormed {
                                            callee: Wtf8String::from("function"),
                                            name: fn_name.clone(),
                                            index: BigInt::from(index),
                                            expected: Wtf8String::from("a palette record"),
                                            why: Wtf8String::from(why),
                                        },
                                    ))
                                })?;
                            } else {
                                return Err(EvalError::Runtime(RuntimeError::new(
                                    Problem::ArgNotWellFormed {
                                        callee: Wtf8String::from("function"),
                                        name: fn_name.clone(),
                                        index: BigInt::from(index),
                                        expected: Wtf8String::from("a palette record"),
                                        why: Wtf8String::from(format!(
                                            "Invalid color: a value of class `{}` is not a color.",
                                            v.class_name()
                                        )),
                                    },
                                )));
                            }
                        }
                    }
                }
            }
            Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgNotWellFormed {
                    callee: Wtf8String::from("function"),
                    name: fn_name.clone(),
                    index: BigInt::from(index),
                    expected: Wtf8String::from("a palette record"),
                    why: Wtf8String::from("`style` must be a `Record` or a `Null`."),
                },
            )))
        }
        other => Err(EvalError::Runtime(RuntimeError::new(
            Problem::ArgWrongClass {
                callee: Wtf8String::from("function"),
                name: fn_name.clone(),
                index: BigInt::from(index),
                expected: vec![Wtf8String::from("Record")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
            },
        ))),
    }
}

/// Validates a stack value passed to `new Error(..., stack: s)` or braced
/// `throw { ..., stack: s }`, matching `FabricError.stackProblemElseNull`.
pub(crate) fn validate_error_stack(val: &RuntimeValue) -> Result<Value, String> {
    match val {
        RuntimeValue::Data(Value::Array(arr)) => {
            for item in arr.items() {
                if let ArrayItem::Holes { index, .. } = item {
                    return Err(format!("It has a hole at index {index}."));
                }
            }
            for item in arr.items() {
                if let ArrayItem::Value { index, value } = item {
                    validate_stack_frame_data(value, index)?;
                }
            }
            Ok(Value::Array(arr.clone()))
        }
        RuntimeValue::RuntimeArray(arr) => {
            let mut cursor = 0usize;
            for (index, elem) in arr.entries() {
                if *index > cursor {
                    return Err(format!("It has a hole at index {cursor}."));
                }
                validate_stack_frame_runtime(elem, *index)?;
                cursor = *index + 1;
            }
            if arr.len() > cursor {
                return Err(format!("It has a hole at index {cursor}."));
            }
            unreachable!("validated stack frame cannot hold non-data objects")
        }
        _ => unreachable!("caller checks Array class"),
    }
}

fn validate_stack_frame_data(frame: &Value, index: usize) -> Result<(), String> {
    let where_lo = format!("its element at index {index}");
    let where_hi = format!("Its element at index {index}");
    let Value::Record(rec) = frame else {
        return Err(format!(
            "{where_hi} must be a `Record`; got a value of class `{}`.",
            frame.class_name()
        ));
    };
    let mut has_span = false;
    for (key, value) in rec.iter() {
        match key.as_str() {
            Some("name") => {
                if !matches!(value, Value::Symbol(_)) {
                    return Err(format!(
                        "The `name` of {where_lo} must be a `Symbol`; got a value of class `{}`.",
                        value.class_name()
                    ));
                }
            }
            Some("span") => {
                let Value::Record(srec) = value else {
                    return Err(format!(
                        "The `span` of {where_lo} must be a `Record`; got a value of class `{}`.",
                        value.class_name()
                    ));
                };
                for (fk, fv) in srec.iter() {
                    let expected_cls = match fk.as_str() {
                        Some("length" | "start") => "Int",
                        Some("path") => "String",
                        _ => {
                            return Err(format!(
                                "The `span` of {where_lo} has an unknown key, `{}`.",
                                content_of_wtf8(fk)
                            ));
                        }
                    };
                    if fv.class_name() != expected_cls {
                        let article = if expected_cls == "Int" { "an" } else { "a" };
                        return Err(format!(
                            "The `{}` of the `span` of {where_lo} must be {article} `{expected_cls}`; got a value of class `{}`.",
                            fk.as_str().unwrap_or(""),
                            fv.class_name()
                        ));
                    }
                }
                has_span = true;
            }
            _ => {
                return Err(format!(
                    "{where_hi} has an unknown key, `{}`.",
                    content_of_wtf8(key)
                ));
            }
        }
    }
    if !has_span {
        return Err(format!("{where_hi} has no `span`."));
    }
    Ok(())
}

fn validate_stack_frame_runtime(frame: &RuntimeValue, index: usize) -> Result<(), String> {
    match frame {
        RuntimeValue::Data(v) => validate_stack_frame_data(v, index),
        RuntimeValue::RuntimeRecord(map) => {
            let where_lo = format!("its element at index {index}");
            let where_hi = format!("Its element at index {index}");
            let mut has_span = false;
            for (key, value) in map.iter() {
                match key.as_str() {
                    Some("name") => {
                        if !matches!(value, RuntimeValue::Data(Value::Symbol(_))) {
                            return Err(format!(
                                "The `name` of {where_lo} must be a `Symbol`; got a value of class `{}`.",
                                value.class_name()
                            ));
                        }
                    }
                    Some("span") => match value {
                        RuntimeValue::Data(Value::Record(_)) => {
                            validate_stack_frame_data(
                                &Value::Record(
                                    FabricRecord::from_map(BTreeMap::from([(
                                        Wtf8String::from("span"),
                                        match value {
                                            RuntimeValue::Data(dv) => dv.clone(),
                                            _ => unreachable!(),
                                        },
                                    )]))
                                    .unwrap(),
                                ),
                                index,
                            )?;
                            has_span = true;
                        }
                        RuntimeValue::RuntimeRecord(smap) => {
                            for (fk, fv) in smap.iter() {
                                let expected_cls = match fk.as_str() {
                                    Some("length" | "start") => "Int",
                                    Some("path") => "String",
                                    _ => {
                                        return Err(format!(
                                            "The `span` of {where_lo} has an unknown key, `{}`.",
                                            content_of_wtf8(fk)
                                        ));
                                    }
                                };
                                if fv.class_name().as_ref() != expected_cls {
                                    let article = if expected_cls == "Int" { "an" } else { "a" };
                                    return Err(format!(
                                        "The `{}` of the `span` of {where_lo} must be {article} `{expected_cls}`; got a value of class `{}`.",
                                        fk.as_str().unwrap_or(""),
                                        fv.class_name()
                                    ));
                                }
                            }
                            has_span = true;
                        }
                        other => {
                            return Err(format!(
                                "The `span` of {where_lo} must be a `Record`; got a value of class `{}`.",
                                other.class_name()
                            ));
                        }
                    },
                    _ => {
                        return Err(format!(
                            "{where_hi} has an unknown key, `{}`.",
                            content_of_wtf8(key)
                        ));
                    }
                }
            }
            if !has_span {
                return Err(format!("{where_hi} has no `span`."));
            }
            Ok(())
        }
        other => Err(format!(
            "Its element at index {index} must be a `Record`; got a value of class `{}`.",
            other.class_name()
        )),
    }
}

/// Evaluates `format.parse(text, path?: ...)` for `fval1` (and reports
/// `Unsupported` for other formats).
pub(crate) fn eval_data_format_parse(
    df: DataFormatKind,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    arg_spans: &[Span],
) -> Result<RuntimeValue, EvalError> {
    if !matches!(
        df,
        DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc
            | DataFormatKind::String
            | DataFormatKind::FlanCode
    ) {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::ObjectLacksMethod {
                form: Wtf8String::from("method"),
                object_name: Some(Wtf8String::from(df.name())),
                name: Some(Wtf8String::from("parse")),
            },
        )));
    }
    if df != DataFormatKind::Fval1 {
        return Err(EvalError::Unsupported(format!(
            "Data format `{}` `.parse()` is not supported yet.",
            df.name()
        )));
    }
    if args.len() != 1 {
        return Err(EvalError::Runtime(RuntimeError::new(Problem::ArgCount {
            callee: Wtf8String::from("method"),
            name: Some(Wtf8String::from("parse")),
            min: BigInt::from(1),
            max: Some(BigInt::from(1)),
            actual: BigInt::from(args.len()),
        })));
    }
    for k in keywords.keys() {
        if k.as_str() != Some("path") {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::KeywordUnknown {
                    callee: Wtf8String::from("method"),
                    name: Some(Wtf8String::from("parse")),
                    key: k.clone(),
                },
            )));
        }
    }
    let path_str = match keywords.get(&Wtf8String::from("path")) {
        None => "text".to_string(),
        Some(RuntimeValue::Data(Value::String(s))) => s
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| visible_of_wtf8(s)),
        Some(other) => {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionWrongClass {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("path"),
                    expected: vec![Wtf8String::from("String")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                },
            )));
        }
    };
    let text = match &args[0] {
        RuntimeValue::Data(Value::String(s)) => match s.as_str() {
            Some(u) => u.to_string(),
            None => {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::NotWellFormed {
                        format_name: Some(Wtf8String::from("fval1")),
                        message: Wtf8String::from("Invalid UTF-8."),
                        path: Some(Wtf8String::from(path_str)),
                        line: None,
                        column: None,
                    },
                )));
            }
        },
        RuntimeValue::Data(Value::Blob(b)) => match std::str::from_utf8(b) {
            Ok(u) => u.to_string(),
            Err(e) => {
                let valid_up_to = e.valid_up_to();
                let valid_prefix = std::str::from_utf8(&b[..valid_up_to]).unwrap_or("");
                let loc = SyntaxLocation::from_offset(valid_prefix, Some(&path_str), valid_up_to);
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::NotWellFormed {
                        format_name: Some(Wtf8String::from("fval1")),
                        message: Wtf8String::from(format!(
                            "Invalid UTF-8 byte sequence at byte {valid_up_to}."
                        )),
                        path: Some(Wtf8String::from(path_str)),
                        line: loc.line.map(BigInt::from),
                        column: loc.column.map(BigInt::from),
                    },
                )));
            }
        },
        other => {
            let mut err = RuntimeError::new(Problem::ArgWrongClass {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("parse"),
                index: BigInt::from(1),
                expected: vec![Wtf8String::from("String"), Wtf8String::from("Blob")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
            });
            if let Some(sp) = arg_spans.first() {
                err = err.with_span(sp.clone());
            }
            return Err(EvalError::Runtime(err));
        }
    };
    match parse_value(&text, Some(&path_str)) {
        Ok(val) => Ok(RuntimeValue::Data(val)),
        Err(syn) => Err(EvalError::Runtime(syn.into_runtime_error(Some("fval1")))),
    }
}

/// Parsed write/template formatting options.
pub(crate) struct PrintOptions {
    pub(crate) layout: Layout,
    pub(crate) indent: usize,
    pub(crate) prefixed: bool,
    pub(crate) palette: Option<Palette>,
    pub(crate) width: RenderWidth,
    pub(crate) has_palette: bool,
    pub(crate) has_width: bool,
}

/// Evaluates `format.write(stream, value, ...)` for `fval1` and `debug`.
pub(crate) fn eval_data_format_write(
    df: DataFormatKind,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    arg_spans: &[Span],
) -> Result<Option<RuntimeValue>, EvalError> {
    if !matches!(df, DataFormatKind::Fval1 | DataFormatKind::Debug) {
        return Err(EvalError::Unsupported(format!(
            "Data format `{}` `.write()` is not supported yet.",
            df.name()
        )));
    }
    if args.len() != 2 {
        return Err(EvalError::Runtime(RuntimeError::new(Problem::ArgCount {
            callee: Wtf8String::from("method"),
            name: Some(Wtf8String::from("write")),
            min: BigInt::from(2),
            max: Some(BigInt::from(2)),
            actual: BigInt::from(args.len()),
        })));
    }
    let allowed = [
        "layout",
        "indent",
        "prefixed",
        "incrementalWrites",
        "palette",
        "width",
    ];
    for k in keywords.keys() {
        if !k.as_str().is_some_and(|s| allowed.contains(&s)) {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::KeywordUnknown {
                    callee: Wtf8String::from("method"),
                    name: Some(Wtf8String::from("write")),
                    key: k.clone(),
                },
            )));
        }
    }
    let RuntimeValue::OutputStream(ref stream) = args[0] else {
        let mut err = RuntimeError::new(Problem::ArgWrongClass {
            callee: Wtf8String::from("method"),
            name: Wtf8String::from("write"),
            index: BigInt::from(1),
            expected: vec![Wtf8String::from("OutputStream")],
            class_name: Wtf8String::from(args[0].class_name().as_ref()),
        });
        if let Some(sp) = arg_spans.first() {
            err = err.with_span(sp.clone());
        }
        return Err(EvalError::Runtime(err));
    };

    let mut opts = parse_print_options(df.name(), keywords, Layout::Indented, false)?;
    if (!opts.has_palette || !opts.has_width)
        && let Some((def_pal, def_width)) = stream.default_style()
    {
        if !opts.has_palette {
            opts.palette = def_pal;
        }
        if !opts.has_width {
            opts.width = def_width;
        }
    }
    if !opts.has_palette
        && opts.width.is_unlimited()
        && let Some(ref p) = opts.palette
        && p.has(PaletteKey::Kind(SpanKind::Border))
    {
        opts.palette = Some(p.without(PaletteKey::Kind(SpanKind::Border)));
    }
    let rendered = render_formatted_value(df.name(), &args[1], &opts)?;
    let mut bytes = rendered.into_bytes();
    bytes.push(b'\n');
    stream.write_bytes(&bytes)?;
    Ok(None)
}

pub(crate) fn parse_print_options(
    format_name: &str,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    default_layout: Layout,
    _is_template: bool,
) -> Result<PrintOptions, EvalError> {
    let mut layout = default_layout;
    let mut explicit_layout = false;
    let mut indent = 2usize;
    let mut prefixed = false;
    let mut palette: Option<Palette> = None;
    let mut width = RenderWidth::Unlimited;
    let mut has_palette = false;
    let mut has_width = false;

    if let Some(lv) = keywords.get(&Wtf8String::from("layout")) {
        let RuntimeValue::Data(Value::Symbol(s)) = lv else {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionWrongClass {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("layout"),
                    expected: vec![Wtf8String::from("Symbol")],
                    class_name: Wtf8String::from(lv.class_name().as_ref()),
                },
            )));
        };
        layout = match s.as_str() {
            Some("compact") => Layout::Compact,
            Some("indented") => Layout::Indented,
            _ => {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::PrintLayoutUnknown {
                        name: s.as_wtf8().clone(),
                    },
                )));
            }
        };
        explicit_layout = true;
    }

    if let Some(iv) = keywords.get(&Wtf8String::from("indent")) {
        let RuntimeValue::Data(Value::Int(n)) = iv else {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionWrongClass {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("indent"),
                    expected: vec![Wtf8String::from("Int")],
                    class_name: Wtf8String::from(iv.class_name().as_ref()),
                },
            )));
        };
        let valid_indent = usize::try_from(n.as_bigint())
            .ok()
            .filter(|&v| (1..=16).contains(&v));
        let Some(step) = valid_indent else {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionWrongValue {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("indent"),
                    expected: Wtf8String::from("an integer from 1 through 16"),
                    actual: Wtf8String::from(n.as_bigint().to_string()),
                },
            )));
        };
        if explicit_layout && layout == Layout::Compact {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionExcluded {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("indent"),
                    other: Wtf8String::from("layout: @compact"),
                },
            )));
        }
        if !explicit_layout {
            layout = Layout::Indented;
        }
        indent = step;
    }

    if let Some(pv) = keywords.get(&Wtf8String::from("prefixed")) {
        let RuntimeValue::Data(Value::Boolean(b)) = pv else {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionWrongClass {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("prefixed"),
                    expected: vec![Wtf8String::from("Boolean")],
                    class_name: Wtf8String::from(pv.class_name().as_ref()),
                },
            )));
        };
        if format_name == "debug" {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionNotForFormat {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("prefixed"),
                    format_name: Wtf8String::from(format_name),
                },
            )));
        }
        prefixed = *b;
    }

    if let Some(iw) = keywords.get(&Wtf8String::from("incrementalWrites"))
        && !matches!(iw, RuntimeValue::Data(Value::Boolean(_)))
    {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::OptionWrongClass {
                subject: Wtf8String::from("keyword"),
                key: Wtf8String::from("incrementalWrites"),
                expected: vec![Wtf8String::from("Boolean")],
                class_name: Wtf8String::from(iw.class_name().as_ref()),
            },
        )));
    }

    if let Some(wv) = keywords.get(&Wtf8String::from("width")) {
        has_width = true;
        match wv {
            RuntimeValue::Data(Value::Symbol(s)) if s.as_str() == Some("none") => {
                width = RenderWidth::Unlimited;
            }
            RuntimeValue::Data(Value::Symbol(s)) => {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::WidthUnknown {
                        subject: Wtf8String::from("keyword"),
                        name: s.as_wtf8().clone(),
                    },
                )));
            }
            RuntimeValue::Data(Value::Int(n)) => {
                let valid_cols = usize::try_from(n.as_bigint())
                    .ok()
                    .filter(|c| (flan_tty::MIN_WIDTH..=flan_tty::MAX_WIDTH).contains(c));
                let Some(cols) = valid_cols else {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::OptionWrongValue {
                            subject: Wtf8String::from("print"),
                            key: Wtf8String::from("width"),
                            expected: Wtf8String::from(format!(
                                "an integer from {} through {}, or `@none`",
                                flan_tty::MIN_WIDTH,
                                flan_tty::MAX_WIDTH
                            )),
                            actual: Wtf8String::from(n.as_bigint().to_string()),
                        },
                    )));
                };
                width = RenderWidth::Columns(cols);
            }
            other => {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::OptionWrongClass {
                        subject: Wtf8String::from("keyword"),
                        key: Wtf8String::from("width"),
                        expected: vec![Wtf8String::from("Int"), Wtf8String::from("Symbol")],
                        class_name: Wtf8String::from(other.class_name().as_ref()),
                    },
                )));
            }
        }
    }

    if let Some(palv) = keywords.get(&Wtf8String::from("palette")) {
        has_palette = true;
        let RuntimeValue::Data(v @ Value::Record(_)) = palv else {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionWrongClass {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("palette"),
                    expected: vec![Wtf8String::from("Record")],
                    class_name: Wtf8String::from(palv.class_name().as_ref()),
                },
            )));
        };
        let pal = Palette::from_value(v).map_err(|why| {
            EvalError::Runtime(RuntimeError::new(Problem::OptionNotWellFormed {
                subject: Wtf8String::from("print"),
                key: Wtf8String::from("palette"),
                expected: Wtf8String::from("a palette record"),
                why: Wtf8String::from(why),
            }))
        })?;
        palette = Some(pal);
    }

    Ok(PrintOptions {
        layout,
        indent,
        prefixed,
        palette,
        width,
        has_palette,
        has_width,
    })
}

pub(crate) fn render_formatted_value(
    format_name: &str,
    val: &RuntimeValue,
    opts: &PrintOptions,
) -> Result<String, EvalError> {
    let mode = match format_name {
        "fval1" => FormatMode::Fval1 {
            prefixed: opts.prefixed,
        },
        "debug" => FormatMode::Debug,
        other => {
            return Err(EvalError::Unsupported(format!(
                "Template/write format `{other}` is not supported yet."
            )));
        }
    };
    if opts.palette.is_none() && opts.width == RenderWidth::Unlimited {
        let mut sink = TextSink::new();
        write_runtime_value_with_indent(val, opts.layout, mode, opts.indent, &mut sink)?;
        return Ok(sink.into_string());
    }
    let pal = opts.palette.clone().unwrap_or_default();
    let renderer = AnsiRenderer::new(pal, opts.width)
        .map_err(|_| EvalError::Runtime(RuntimeError::new(Problem::BorderWithoutWidth {})))?;
    let mut rendered = String::new();
    {
        let mut rendering = renderer.start_rendering(|chunk| rendered.push_str(chunk));
        write_runtime_value_with_indent(val, opts.layout, mode, opts.indent, &mut rendering)?;
        rendering.finish();
    }
    Ok(rendered)
}

/// Renders text for `OutputStream.printStr(..., style: ...)` (`ValueFormatter.printedStringOf`).
pub(crate) fn render_printed_string(
    text: &str,
    style_val: &RuntimeValue,
) -> Result<String, EvalError> {
    let RuntimeValue::Data(v @ Value::Record(_)) = style_val else {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::OptionWrongClass {
                subject: Wtf8String::from("keyword"),
                key: Wtf8String::from("style"),
                expected: vec![Wtf8String::from("Record")],
                class_name: Wtf8String::from(style_val.class_name().as_ref()),
            },
        )));
    };
    let span_style = Style::from_value(v).map_err(|why| {
        EvalError::Runtime(RuntimeError::new(Problem::OptionNotWellFormed {
            subject: Wtf8String::from("print"),
            key: Wtf8String::from("style"),
            expected: Wtf8String::from("a style record"),
            why: Wtf8String::from(why),
        }))
    })?;
    if span_style.is_empty() || text.is_empty() {
        return Ok(text.to_string());
    }
    let pal = Palette::single(PaletteKey::Kind(SpanKind::String), span_style);
    let renderer = AnsiRenderer::new(pal, RenderWidth::Unlimited)
        .expect("unlimited width without border cannot fail");
    let mut rendered = String::new();
    {
        let mut rendering = renderer.start_rendering(|chunk| rendered.push_str(chunk));
        for (idx, line) in text.split('\n').enumerate() {
            if idx != 0 {
                rendering.emit(SpanKind::Whitespace, "\n");
            }
            if !line.is_empty() {
                rendering.emit(SpanKind::String, line);
            }
        }
        rendering.finish();
    }
    Ok(rendered)
}

// ---------------------------------------------------------------------------
// Template interpolation helpers (`TemplateRenderer.js`)
// ---------------------------------------------------------------------------

/// Cooks raw template pieces from an `Array` of `String`s, matching
/// `TemplateRenderer.#piecesOf`.
pub(crate) fn cook_template_pieces(
    pieces_val: &RuntimeValue,
) -> Result<Vec<Wtf8String>, EvalError> {
    let RuntimeValue::Data(Value::Array(arr)) = pieces_val else {
        if let RuntimeValue::RuntimeArray(arr) = pieces_val {
            // Find first non-string or hole.
            let mut cursor = 0usize;
            for (idx, elem) in arr.entries() {
                if *idx > cursor {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::ArgWrongValue {
                            callee: Wtf8String::from("method"),
                            name: Wtf8String::from("interpolate"),
                            index: BigInt::from(1),
                            expected: Wtf8String::from("an array of `string`s"),
                            actual: Wtf8String::from(format!("a hole at index {cursor}")),
                        },
                    )));
                }
                if !matches!(elem, RuntimeValue::Data(Value::String(_))) {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::ArgWrongValue {
                            callee: Wtf8String::from("method"),
                            name: Wtf8String::from("interpolate"),
                            index: BigInt::from(1),
                            expected: Wtf8String::from("an array of `string`s"),
                            actual: Wtf8String::from(format!(
                                "a value of class `{}` at index {idx}",
                                elem.class_name()
                            )),
                        },
                    )));
                }
                cursor = *idx + 1;
            }
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(1),
                    expected: Wtf8String::from("an array of `string`s"),
                    actual: Wtf8String::from(format!("a hole at index {cursor}")),
                },
            )));
        }
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::ArgWrongClass {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("interpolate"),
                index: BigInt::from(1),
                expected: vec![Wtf8String::from("Array")],
                class_name: Wtf8String::from(pieces_val.class_name().as_ref()),
            },
        )));
    };

    let mut out = Vec::with_capacity(arr.len());
    for i in 0..arr.len() {
        let Some(piece) = arr.get(i) else {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(1),
                    expected: Wtf8String::from("an array of `string`s"),
                    actual: Wtf8String::from(format!("a hole at index {i}")),
                },
            )));
        };
        let Value::String(s) = piece else {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(1),
                    expected: Wtf8String::from("an array of `string`s"),
                    actual: Wtf8String::from(format!(
                        "a value of class `{}` at index {i}",
                        piece.class_name()
                    )),
                },
            )));
        };
        let cooked = cook_string_escapes(s).map_err(|e| {
            let why = match e {
                CookEscapeError::MissingBrace => "Expected `{` after `\\u`.".to_string(),
                CookEscapeError::InvalidUnicode => "Invalid `\\u{...}` escape.".to_string(),
                CookEscapeError::CodePointOutOfRange(hex) => {
                    format!("Code point out of range: `\\u{{{hex}}}`.")
                }
                CookEscapeError::TrailingBackslash => "A `\\` ends it.".to_string(),
                CookEscapeError::InvalidEscape(ch) => format!("Invalid escape: `\\{ch}`."),
            };
            EvalError::Runtime(RuntimeError::new(Problem::TemplateEscapeNotWellFormed {
                piece: BigInt::from(i),
                why: Wtf8String::from(why),
            }))
        })?;
        out.push(cooked);
    }
    Ok(out)
}

/// Parsed options for rendering a single template hole.
pub(crate) struct ParsedTemplateHole {
    pub(crate) value: Option<RuntimeValue>,
    pub(crate) directive: Option<Wtf8String>,
    pub(crate) format_options: BTreeMap<Wtf8String, RuntimeValue>,
    pub(crate) min_width: Option<usize>,
    pub(crate) max_width: Option<usize>,
    pub(crate) array_spec: Option<TemplateArraySpec>,
}

/// Parsed `array: { sep, lastSep?, pairSep?, open?, close?, empty?, map? }` spec.
pub(crate) struct TemplateArraySpec {
    pub(crate) sep: Wtf8String,
    pub(crate) last_sep: Wtf8String,
    pub(crate) pair_sep: Wtf8String,
    pub(crate) open: Wtf8String,
    pub(crate) close: Wtf8String,
    pub(crate) empty: Wtf8String,
    pub(crate) map: Option<RuntimeValue>,
}

impl TemplateArraySpec {
    pub(crate) fn sep_before(&self, at: usize, count: usize) -> &Wtf8String {
        if at == 0 {
            // Caller ignores empty at == 0.
            &self.sep
        } else if at + 1 < count {
            &self.sep
        } else if count == 2 {
            &self.pair_sep
        } else {
            &self.last_sep
        }
    }
}

const KNOWN_TEMPLATE_FORMATS: &[&str] = &["debug", "fval1", "fvj1", "json", "jsonc"];
const TEMPLATE_FORMAT_KEYWORDS: &[&str] = &["layout", "indent", "prefixed", "palette", "width"];

/// Validates and extracts a template hole record (or AST hole parts).
pub(crate) fn parse_template_hole(
    value: Option<RuntimeValue>,
    directive: Option<Wtf8String>,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<ParsedTemplateHole, EvalError> {
    let mut min_width: Option<BigInt> = None;
    let mut max_width: Option<BigInt> = None;
    let mut format_options = BTreeMap::new();
    let mut array_spec = None;

    for (k, v) in keywords {
        match k.as_str() {
            Some("minWidth") => {
                min_width = Some(parse_template_width("minWidth", v)?);
            }
            Some("maxWidth") => {
                max_width = Some(parse_template_width("maxWidth", v)?);
            }
            Some("array") => {
                array_spec = Some(parse_template_array_spec(v)?);
            }
            Some(ks)
                if directive
                    .as_ref()
                    .and_then(|d| d.as_str())
                    .is_some_and(|d| d != "quote" && KNOWN_TEMPLATE_FORMATS.contains(&d))
                    && TEMPLATE_FORMAT_KEYWORDS.contains(&ks) =>
            {
                format_options.insert(k.clone(), v.clone());
            }
            _ => {
                if let Some(ref d) = directive
                    && !d
                        .as_str()
                        .is_some_and(|ds| ds == "quote" || KNOWN_TEMPLATE_FORMATS.contains(&ds))
                {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::TemplateUnknownDirective {
                            directive: d.clone(),
                        },
                    )));
                }
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::TemplateKeywordUnknown {
                        directive: directive.clone(),
                        key: k.clone(),
                    },
                )));
            }
        }
    }

    if let (Some(mn), Some(mx)) = (&min_width, &max_width)
        && mx < mn
    {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::TemplateMaxBelowMin {
                min: mn.clone(),
                max: mx.clone(),
            },
        )));
    }

    check_template_directive(directive.as_ref())?;

    let min_u = min_width.map(|n| usize::try_from(&n).unwrap_or(usize::MAX));
    let max_u = max_width.map(|n| usize::try_from(&n).unwrap_or(usize::MAX));

    Ok(ParsedTemplateHole {
        value,
        directive,
        format_options,
        min_width: min_u,
        max_width: max_u,
        array_spec,
    })
}

/// Validates a hole record passed directly to `intrinsics.interpolate(pieces, ...holes)`.
pub(crate) fn parse_template_hole_record(
    hole: &RuntimeValue,
    arg_index: usize,
) -> Result<ParsedTemplateHole, EvalError> {
    let map: BTreeMap<Wtf8String, RuntimeValue> = match hole {
        RuntimeValue::Data(Value::Record(rec)) => rec
            .iter()
            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
            .collect(),
        RuntimeValue::RuntimeRecord(m) => (**m).clone(),
        other => {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongClass {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: vec![Wtf8String::from("Record")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                },
            )));
        }
    };
    let expected = "a record of a hole's `value`, `name`, and `keywords`";
    for k in map.keys() {
        if !matches!(k.as_str(), Some("value" | "name" | "keywords")) {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: Wtf8String::from(expected),
                    actual: Wtf8String::from(format!(
                        "a record with the key `{}`",
                        content_of_wtf8(k)
                    )),
                },
            )));
        }
    }
    let directive = match map.get(&Wtf8String::from("name")) {
        None => None,
        Some(RuntimeValue::Data(Value::Symbol(s))) => Some(s.as_wtf8().clone()),
        Some(other) => {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: Wtf8String::from(expected),
                    actual: Wtf8String::from(format!("a `name` of class `{}`", other.class_name())),
                },
            )));
        }
    };
    let keywords: BTreeMap<Wtf8String, RuntimeValue> = match map.get(&Wtf8String::from("keywords"))
    {
        None => BTreeMap::new(),
        Some(RuntimeValue::Data(Value::Record(r))) => r
            .iter()
            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
            .collect(),
        Some(RuntimeValue::RuntimeRecord(m)) => (**m).clone(),
        Some(other) => {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: Wtf8String::from(expected),
                    actual: Wtf8String::from(format!(
                        "`keywords` of class `{}`",
                        other.class_name()
                    )),
                },
            )));
        }
    };
    let value = map.get(&Wtf8String::from("value")).cloned();
    parse_template_hole(value, directive, &keywords)
}

fn check_template_directive(directive: Option<&Wtf8String>) -> Result<(), EvalError> {
    if let Some(d) = directive
        && !d
            .as_str()
            .is_some_and(|ds| ds == "quote" || KNOWN_TEMPLATE_FORMATS.contains(&ds))
    {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::TemplateUnknownDirective {
                directive: d.clone(),
            },
        )));
    }
    Ok(())
}

fn parse_template_width(key: &str, val: &RuntimeValue) -> Result<BigInt, EvalError> {
    let RuntimeValue::Data(Value::Int(n)) = val else {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::OptionWrongClass {
                subject: Wtf8String::from("keyword"),
                key: Wtf8String::from(key),
                expected: vec![Wtf8String::from("Int")],
                class_name: Wtf8String::from(val.class_name().as_ref()),
            },
        )));
    };
    if n.sign() == Sign::Minus {
        return Err(EvalError::Runtime(RuntimeError::new(
            Problem::OptionNegative {
                subject: Wtf8String::from("keyword"),
                key: Wtf8String::from(key),
                value: n.as_bigint().clone(),
            },
        )));
    }
    Ok(n.as_bigint().clone())
}

fn parse_template_array_spec(val: &RuntimeValue) -> Result<TemplateArraySpec, EvalError> {
    let bad = |why: String| -> EvalError {
        EvalError::Runtime(RuntimeError::new(Problem::OptionNotWellFormed {
            subject: Wtf8String::from("keyword"),
            key: Wtf8String::from("array"),
            expected: Wtf8String::from("a record of how to render an array"),
            why: Wtf8String::from(why),
        }))
    };

    let map: BTreeMap<Wtf8String, RuntimeValue> = match val {
        RuntimeValue::Data(Value::Record(r)) => r
            .iter()
            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
            .collect(),
        RuntimeValue::RuntimeRecord(m) => (**m).clone(),
        other => {
            return Err(EvalError::Runtime(RuntimeError::new(
                Problem::OptionWrongClass {
                    subject: Wtf8String::from("keyword"),
                    key: Wtf8String::from("array"),
                    expected: vec![Wtf8String::from("Record")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                },
            )));
        }
    };

    let mut texts: BTreeMap<&'static str, Wtf8String> = BTreeMap::new();
    let mut map_fn: Option<RuntimeValue> = None;
    for (k, v) in map {
        match k.as_str() {
            Some(ks @ ("sep" | "lastSep" | "pairSep" | "open" | "close" | "empty")) => {
                let RuntimeValue::Data(Value::String(ref s)) = v else {
                    return Err(bad(format!(
                        "Its `{ks}` must be a `String`; got a value of class `{}`.",
                        v.class_name()
                    )));
                };
                let static_key = match ks {
                    "sep" => "sep",
                    "lastSep" => "lastSep",
                    "pairSep" => "pairSep",
                    "open" => "open",
                    "close" => "close",
                    "empty" => "empty",
                    _ => unreachable!(),
                };
                texts.insert(static_key, s.clone());
            }
            Some("map") => {
                if !matches!(v, RuntimeValue::Function(_)) {
                    return Err(bad(format!(
                        "Its `map` must be callable; got a value of class `{}`.",
                        v.class_name()
                    )));
                }
                map_fn = Some(v);
            }
            _ => {
                return Err(bad(format!(
                    "It has an unknown key, `{}`.",
                    content_of_wtf8(&k)
                )));
            }
        }
    }

    let Some(sep) = texts.remove("sep") else {
        return Err(bad("It has no `sep`.".to_string()));
    };
    let last_sep = texts.remove("lastSep").unwrap_or_else(|| sep.clone());
    let pair_sep = texts.remove("pairSep").unwrap_or_else(|| last_sep.clone());
    let open = texts.remove("open").unwrap_or_else(Wtf8String::empty);
    let close = texts.remove("close").unwrap_or_else(Wtf8String::empty);
    let empty = texts.remove("empty").unwrap_or_else(|| open.concat(&close));

    Ok(TemplateArraySpec {
        sep,
        last_sep,
        pair_sep,
        open,
        close,
        empty,
        map: map_fn,
    })
}

/// Renders one non-array value according to a template directive and format options.
pub(crate) fn render_template_item(
    value: Option<&RuntimeValue>,
    directive: Option<&Wtf8String>,
    format_options: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<Wtf8String, EvalError> {
    check_template_directive(directive)?;
    let Some(val) = value else {
        return Ok(Wtf8String::empty());
    };
    match directive.and_then(|d| d.as_str()) {
        None => {
            if let RuntimeValue::Data(Value::String(s)) = val {
                return Ok(s.clone());
            }
            Ok(Wtf8String::from(stringify_runtime_debug(
                val,
                Layout::Compact,
            )?))
        }
        Some("quote") => {
            let RuntimeValue::Data(Value::String(_)) = val else {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::TemplateQuoteNotString {
                        class_name: Wtf8String::from(val.class_name().as_ref()),
                    },
                )));
            };
            Ok(Wtf8String::from(stringify_runtime_fval1(
                val,
                Layout::Compact,
                false,
            )?))
        }
        Some(fmt) => {
            let opts = parse_print_options(fmt, format_options, Layout::Compact, true)?;
            let rendered = render_formatted_value(fmt, val, &opts)?;
            Ok(Wtf8String::from(rendered))
        }
    }
}

/// Applies `maxWidth` truncation and `minWidth` space padding in display columns.
pub(crate) fn apply_template_widths(
    mut text: Wtf8String,
    min_width: Option<usize>,
    max_width: Option<usize>,
) -> Result<Wtf8String, EvalError> {
    if let Some(max) = max_width
        && flan_text_width::display_width_wtf8(&text) > max
    {
        if let Some(s) = text.as_str() {
            let mut out = String::new();
            let mut width = 0usize;
            for cell in flan_text_width::cells(s) {
                if width + cell.width > max {
                    break;
                }
                out.push_str(cell.text);
                width += cell.width;
            }
            text = Wtf8String::from(out);
        } else {
            // Fallback for strings containing unpaired surrogates.
            let mut out = Wtf8Buf::new();
            let mut width = 0usize;
            for cp in text.code_points() {
                let mut single = Wtf8Buf::new();
                let _ = single.push_code_point(cp);
                let single_s = single.into_string();
                let w = flan_text_width::display_width_wtf8(&single_s);
                if width + w > max {
                    break;
                }
                out.push_wtf8(&single_s);
                width += w;
            }
            text = out.into_string();
        }
    }

    if let Some(min) = min_width {
        let width = flan_text_width::display_width_wtf8(&text);
        if width < min {
            let padding = min - width;
            let utf16_len = utf16_code_unit_len(&text);
            if utf16_len.saturating_add(padding) > MAX_TEXT_LENGTH {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::TextTooLong {
                        max: BigInt::from(MAX_TEXT_LENGTH),
                    },
                )));
            }
            let mut buf = Wtf8Buf::with_capacity(text.byte_len() + padding);
            buf.push_wtf8(&text);
            for _ in 0..padding {
                buf.push_char(' ');
            }
            text = buf.into_string();
        }
    }

    Ok(text)
}

/// Counts UTF-16 code units in `s` (for `StringUtil.MAX_LENGTH` checks).
pub(crate) fn utf16_code_unit_len(s: &Wtf8String) -> usize {
    s.code_points()
        .map(|cp| if cp > 0xffff { 2 } else { 1 })
        .sum()
}

/// Checks a value against an already-evaluated non-`void` guard (`Class` fast
/// path matching `GuardCheck.js`).
pub(crate) fn check_class_guard(
    guard: &RuntimeValue,
    val: &RuntimeValue,
    span: Option<&Span>,
) -> Result<(), EvalError> {
    match guard {
        RuntimeValue::Class(cls) => {
            if !cls.is_instance(val) {
                let mut err = RuntimeError::new(Problem::NotAccepted {
                    guard_name: Some(Wtf8String::from(cls.name().as_ref())),
                    class_name: Wtf8String::from(val.class_name().as_ref()),
                    span: None,
                });
                if let Some(sp) = span {
                    err = err.with_span(sp.clone());
                }
                return Err(EvalError::Runtime(err));
            }
            Ok(())
        }
        other => {
            let mut err =
                crate::methods::missing_method_error(other, &Wtf8String::from("assertAccepts"));
            if let Some(sp) = span {
                err = err.with_span(sp.clone());
            }
            Err(EvalError::Runtime(err))
        }
    }
}

/// Constructs an `Error` object from `(problem, cause?, stack?)`, matching
/// `ErrorValues.makeError`.
pub(crate) fn make_error_object(
    iota_id: i64,
    problem: RuntimeValue,
    cause: Option<Arc<ErrorObject>>,
    stack: Value,
) -> Arc<ErrorObject> {
    Arc::new(ErrorObject {
        iota: crate::runtime_value::IotaObject {
            id: iota_id,
            name: None,
        },
        problem,
        cause,
        stack,
    })
}
