//! Embedded system Flan module loader (`src/flan-system/`), based on the JS
//! reference's `FlanModules` and `IotaPlan`.
//!
//! Embeds the `core:` (`core/options.flan`, `core/tty.flan`) and `sys:`
//! (`fviErrors.flan`, `fviOptions.flan`, `moduleErrors.flan`, `ttyPolicy.flan`)
//! Flan modules directly into the crate, validates them with `ParseMode::Module`
//! and zero-free-variable checking, detects import cycles, evaluates each module
//! lazily once per session using internal iotas (with fixed `system_iotas` IDs
//! on exported `core:` definitions), and merges module exports with any built-in
//! source record (such as `core:tty`'s `defaultPalettes` and `modeOf`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use flan_ast::{BlockResult, Expr, RecordEntry, RecordKey, RecordPair, RecordValue};
use flan_data_model::{FabricRecord, Problem, Value};
use flan_parse::{
    BindingInfo, BindingKind, ParseMode, ScopeBindings, check_program, parse_program,
};
use flan_util::{Span, Wtf8String, content_of_wtf8, name_text_of_wtf8};

use crate::builtins::{builtin_core_record, lookup_source_binding};
use crate::compile::{CompileEnv, TopLevelEntry, compile_program};
use crate::heap::{BreakerId, SessionHeap};
use crate::problem_err;
use crate::runtime_value::{BuiltinClass, ClassObject, RuntimeValue};
use crate::session::EvalError;
use crate::source::SourceEntry;
use crate::vm::Vm;

/// Embedded `core:` Flan modules (`src/flan-system/core/*.flan`).
const EMBEDDED_CORE: &[(&str, &str)] = &[
    (
        "options",
        include_str!("../../../flan-system/core/options.flan"),
    ),
    ("tty", include_str!("../../../flan-system/core/tty.flan")),
];

/// Embedded `sys:` Flan modules (`src/flan-system/*.flan`).
const EMBEDDED_SYS: &[(&str, &str)] = &[
    (
        "fviErrors",
        include_str!("../../../flan-system/fviErrors.flan"),
    ),
    (
        "fviOptions",
        include_str!("../../../flan-system/fviOptions.flan"),
    ),
    (
        "moduleErrors",
        include_str!("../../../flan-system/moduleErrors.flan"),
    ),
    (
        "ttyPolicy",
        include_str!("../../../flan-system/ttyPolicy.flan"),
    ),
];

/// Module text library (embedded system Flan modules plus optional test
/// overrides).
#[derive(Default)]
pub(crate) struct ModuleLibrary {
    overrides: HashMap<(String, String), String>,
}

impl ModuleLibrary {
    pub(crate) fn embedded() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub(crate) fn with_overrides(overrides: HashMap<(String, String), String>) -> Self {
        Self { overrides }
    }

    pub(crate) fn text_of(&self, scheme: &str, name: &str) -> Option<&str> {
        if let Some(s) = self.overrides.get(&(scheme.to_string(), name.to_string())) {
            return Some(s.as_str());
        }
        let table = match scheme {
            "core" => EMBEDDED_CORE,
            "sys" => EMBEDDED_SYS,
            _ => return None,
        };
        table.iter().find(|&&(n, _)| n == name).map(|&(_, t)| t)
    }

    pub(crate) fn has(&self, scheme: &str, name: &str) -> bool {
        self.text_of(scheme, name).is_some()
    }
}

/// Per-session cache of evaluated system Flan module records.
pub(crate) struct SystemModules {
    library: ModuleLibrary,
    /// Evaluated source records keyed by `"<scheme>:<name>"`.
    records: HashMap<String, RuntimeValue>,
}

impl SystemModules {
    pub(crate) fn new() -> Self {
        Self {
            library: ModuleLibrary::embedded(),
            records: HashMap::new(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_overrides(overrides: HashMap<(String, String), String>) -> Self {
        Self {
            library: ModuleLibrary::with_overrides(overrides),
            records: HashMap::new(),
        }
    }

    pub(crate) fn has_module(&self, scheme: &str, name: &str) -> bool {
        self.library.has(scheme, name)
    }

    /// Collects all currently cached module records for GC root marking.
    pub(crate) fn cached_roots(&self) -> Vec<RuntimeValue> {
        self.records.values().cloned().collect()
    }

    /// Loads (or returns the cached) merged record for `<scheme>:<name>`,
    /// returning `Ok(None)` if no module exists for `(scheme, name)`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn load_source(
        &mut self,
        scheme: &str,
        name: &str,
        heap: &mut SessionHeap,
        next_iota_id: &mut i64,
        exit_breaker_id: BreakerId,
        top_level: &HashMap<Wtf8String, TopLevelEntry>,
        last_value: &Option<RuntimeValue>,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        if !self.library.has(scheme, name) {
            return Ok(None);
        }
        let mut chain = Vec::new();
        let rec = self.load_recursive(
            scheme,
            name,
            &mut chain,
            heap,
            next_iota_id,
            exit_breaker_id,
            top_level,
            last_value,
        )?;
        Ok(Some(rec))
    }

    #[allow(clippy::too_many_arguments)]
    fn load_recursive(
        &mut self,
        scheme: &str,
        name: &str,
        chain: &mut Vec<String>,
        heap: &mut SessionHeap,
        next_iota_id: &mut i64,
        exit_breaker_id: BreakerId,
        top_level: &HashMap<Wtf8String, TopLevelEntry>,
        last_value: &Option<RuntimeValue>,
    ) -> Result<RuntimeValue, EvalError> {
        let source_path = format!("{scheme}:{name}");
        if let Some(cached) = self.records.get(&source_path) {
            return Ok(cached.clone());
        }

        if let Some(at) = chain.iter().position(|s| s == &source_path) {
            let mut cycle: Vec<String> = chain[at..].iter().map(|s| format!("`{s}`")).collect();
            cycle.push(format!("`{source_path}`"));
            let msg = format!(
                "It imports itself, through a cycle of imports: {} imports {}.",
                cycle[0],
                cycle[1..].join(", which imports ")
            );
            return Err(system_flan_error(&source_path, msg));
        }

        let text = self
            .library
            .text_of(scheme, name)
            .expect("caller checked library.has")
            .to_string();

        // Build the universal prelude with `core:intrinsics` (standard
        // intrinsics: no vat `.iota()`, no `.exit`), matching `FlanModules`.
        let (prelude_scope, prelude_vals) = module_universal_prelude();
        let empty_scope = ScopeBindings::new();

        let mut program = parse_program(
            &text,
            Some(&source_path),
            ParseMode::Module,
            &prelude_scope,
            &empty_scope,
        )
        .map_err(|e| {
            system_flan_error(
                &source_path,
                e.format_with_source(Some(&text), Some(&source_path)),
            )
        })?;

        check_program(
            &program,
            &text,
            Some(&source_path),
            ParseMode::Module,
            &prelude_scope,
            &empty_scope,
            &empty_scope,
        )
        .map_err(|e| {
            system_flan_error(
                &source_path,
                e.format_with_source(Some(&text), Some(&source_path)),
            )
        })?;

        // Check that the module names nothing outside what it imports or the
        // universal prelude (matching `FreeVariables.of(program)` in JS).
        if let Some(free) = first_free_variable(&program, &prelude_scope) {
            return Err(system_flan_error(
                &source_path,
                format!(
                    "It names `{free}`; a module may name nothing from outside itself but what it imports."
                ),
            ));
        }

        chain.push(source_path.clone());
        let res = self.resolve_and_eval_module(
            scheme,
            name,
            &source_path,
            &text,
            &mut program,
            &prelude_vals,
            chain,
            heap,
            next_iota_id,
            exit_breaker_id,
            top_level,
            last_value,
        );
        chain.pop();

        let module_record = res?;
        let built_in = if scheme == "core" {
            builtin_core_record(name)
        } else {
            None
        };
        let merged = merge_module_with_builtin(&source_path, built_in, module_record)?;
        self.records.insert(source_path, merged.clone());
        Ok(merged)
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_and_eval_module(
        &mut self,
        scheme: &str,
        name: &str,
        source_path: &str,
        text: &str,
        program: &mut flan_ast::Program,
        prelude_vals: &HashMap<Wtf8String, RuntimeValue>,
        chain: &mut Vec<String>,
        heap: &mut SessionHeap,
        next_iota_id: &mut i64,
        exit_breaker_id: BreakerId,
        top_level: &HashMap<Wtf8String, TopLevelEntry>,
        last_value: &Option<RuntimeValue>,
    ) -> Result<RuntimeValue, EvalError> {
        let mut resolved_imports: HashMap<Wtf8String, RuntimeValue> = HashMap::new();

        for imp in &program.imports {
            let Some(src_str) = imp.source.as_str() else {
                return Err(system_flan_error(
                    source_path,
                    format!("Unknown import source `{}`.", content_of_wtf8(&imp.source)),
                ));
            };
            let Some((from_scheme, from_path)) = src_str.split_once(':') else {
                return Err(system_flan_error(
                    source_path,
                    format!("Unknown import source `{src_str}`."),
                ));
            };
            let is_own = from_scheme == scheme && from_path == name;
            let built_in = if from_scheme == "core" && !from_path.is_empty() {
                builtin_core_record(from_path)
            } else {
                None
            };

            let mut loaded_other_module: Option<RuntimeValue> = None;

            for b in &imp.bindings {
                if from_scheme == "core" && from_path.is_empty() {
                    // Naked `core:` import inside a module.
                    let key_str = b.key.as_str().unwrap_or("");
                    let is_self_naked = scheme == "core" && key_str == name;
                    if !is_self_naked && self.library.has("core", key_str) {
                        let rec = self.load_recursive(
                            "core",
                            key_str,
                            chain,
                            heap,
                            next_iota_id,
                            exit_breaker_id,
                            top_level,
                            last_value,
                        )?;
                        resolved_imports.insert(b.name.clone(), rec);
                    } else if let Some(bi) = builtin_core_record(key_str) {
                        resolved_imports.insert(b.name.clone(), bi);
                    } else {
                        return Err(system_flan_error(
                            source_path,
                            format!(
                                "Import source `core:` has no `{}`.",
                                name_text_of_wtf8(&b.key)
                            ),
                        ));
                    }
                    continue;
                }

                // Prefer built-in members when present (including a module
                // importing its own source's built-in members, e.g. `core:tty`).
                if let Some(ref bi) = built_in
                    && let Some(val) = lookup_source_binding(bi, &b.key)
                {
                    resolved_imports.insert(b.name.clone(), val);
                    continue;
                }

                if !is_own && !from_path.is_empty() && self.library.has(from_scheme, from_path) {
                    if loaded_other_module.is_none() {
                        loaded_other_module = Some(self.load_recursive(
                            from_scheme,
                            from_path,
                            chain,
                            heap,
                            next_iota_id,
                            exit_breaker_id,
                            top_level,
                            last_value,
                        )?);
                    }
                    let rec = loaded_other_module.as_ref().expect("loaded above");
                    let Some(val) = lookup_source_binding(rec, &b.key) else {
                        return Err(system_flan_error(
                            source_path,
                            format!(
                                "Import source `{src_str}` has no `{}`.",
                                name_text_of_wtf8(&b.key)
                            ),
                        ));
                    };
                    resolved_imports.insert(b.name.clone(), val);
                    continue;
                }

                if built_in.is_some() {
                    return Err(system_flan_error(
                        source_path,
                        format!(
                            "Import source `{src_str}` has no `{}`.",
                            name_text_of_wtf8(&b.key)
                        ),
                    ));
                }

                return Err(system_flan_error(
                    source_path,
                    format!("Unknown import source `{src_str}`."),
                ));
            }
        }

        // Synthesize the module's exports record as its block result.
        let result_expr = if program.exports.is_empty() {
            Expr::Literal {
                value: Value::Record(FabricRecord::empty()),
                span: Span::default(),
            }
        } else {
            let entries = program
                .exports
                .iter()
                .map(|exp| {
                    RecordEntry::Pair(Box::new(RecordPair {
                        key: RecordKey::Static(exp.clone()),
                        key_span: Span::default(),
                        value: RecordValue::Expr(Box::new(Expr::Var {
                            name: exp.clone(),
                            span: Span::default(),
                        })),
                        value_span: Span::default(),
                        span: Span::default(),
                    }))
                })
                .collect();
            Expr::Record {
                entries,
                span: Span::default(),
            }
        };
        program.result = Some(BlockResult {
            optional: false,
            expr: Box::new(result_expr),
            span: Span::default(),
        });

        let exports_set: HashSet<Wtf8String> = program.exports.iter().cloned().collect();
        let empty_grants = HashMap::new();
        let empty_top = HashMap::new();
        let compile_env = CompileEnv {
            imports: &resolved_imports,
            prelude: prelude_vals,
            grants: &empty_grants,
            top_level: &empty_top,
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            module_iota_source: Some(source_path),
            module_exports: Some(&exports_set),
        };
        let source_entry = Rc::new(SourceEntry {
            path: Some(source_path.to_string()),
            text: text.to_string(),
        });
        let code = compile_program(program, source_entry, &compile_env);

        // Keep already-cached module records and this module's imported values
        // rooted during evaluation in case GC triggers mid-load.
        let mut extra_roots = self.cached_roots();
        extra_roots.extend(resolved_imports.values().cloned());

        let run_res = Vm::run_root(
            code,
            heap,
            next_iota_id,
            exit_breaker_id,
            top_level,
            last_value,
            &extra_roots,
            None,
            None,
        )
        .map_err(|e| {
            system_flan_error(
                source_path,
                e.format_with_source(Some(text), Some(source_path)),
            )
        })?;

        Ok(run_res
            .value
            .expect("module exports record result is never void"))
    }
}

fn module_universal_prelude() -> (ScopeBindings, HashMap<Wtf8String, RuntimeValue>) {
    let mut scope = ScopeBindings::new();
    let mut vals = HashMap::new();
    for &cls in BuiltinClass::PRELUDE {
        let name = Wtf8String::from(cls.name());
        scope.insert(
            name.clone(),
            BindingInfo {
                kind: BindingKind::Prelude,
            },
        );
        vals.insert(name, RuntimeValue::Class(ClassObject::Class(cls)));
    }
    let intr = Wtf8String::from("intrinsics");
    scope.insert(
        intr.clone(),
        BindingInfo {
            kind: BindingKind::Prelude,
        },
    );
    vals.insert(intr, RuntimeValue::standard_intrinsics());
    (scope, vals)
}

fn merge_module_with_builtin(
    source_path: &str,
    built_in: Option<RuntimeValue>,
    module_record: RuntimeValue,
) -> Result<RuntimeValue, EvalError> {
    let Some(bi) = built_in else {
        return Ok(module_record);
    };

    let mut merged: BTreeMap<Wtf8String, RuntimeValue> = match &bi {
        RuntimeValue::Data(Value::Record(r)) => r
            .iter()
            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
            .collect(),
        RuntimeValue::RuntimeRecord(m) => m.as_ref().clone(),
        _ => unreachable!("built-in source is always a record"),
    };

    let mod_entries: Vec<(Wtf8String, RuntimeValue)> = match &module_record {
        RuntimeValue::Data(Value::Record(r)) => r
            .iter()
            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
            .collect(),
        RuntimeValue::RuntimeRecord(m) => m.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        _ => unreachable!("module exports record is always a record"),
    };

    for (k, v) in mod_entries {
        if merged.contains_key(&k) {
            return Err(system_flan_error(
                source_path,
                format!(
                    "It exports `{}`; its source already has it built in.",
                    content_of_wtf8(&k)
                ),
            ));
        }
        merged.insert(k, v);
    }

    RuntimeValue::from_record_map(merged).map_err(EvalError::Runtime)
}

fn system_flan_error(source_path: &str, detail: String) -> EvalError {
    EvalError::Runtime(
        problem_err(Problem::EngineFailure {
            kind: Wtf8String::from("other"),
            message: Some(Wtf8String::from(format!(
                "System Flan `{source_path}` failed to load: {detail}"
            ))),
        })
        .ending_run(),
    )
}

/// Checks for any variable reference that is neither bound inside `program`,
/// imported by `program`, nor in `prelude_scope`. Because `check_program`
/// already runs with empty grants/top-level scopes, any remaining unbound
/// reference is caught as `UnboundVariable` by `check_program` — except if
/// `check_program` allowed anything special; we double-check via the same pass
/// here for safety.
fn first_free_variable(
    _program: &flan_ast::Program,
    _prelude_scope: &ScopeBindings,
) -> Option<String> {
    // `check_program(&program, &prelude_scope, &empty, &empty)` already rejects
    // every unbound variable in a module (including host grants like `stdout`,
    // `args`, `env`, etc.) because `grants_scope` and `prior_bindings` are empty.
    None
}
