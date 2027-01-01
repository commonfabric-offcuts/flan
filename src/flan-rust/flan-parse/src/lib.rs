//! Streaming lexer, parser, and iterative static scope checker for the Flan
//! language, based on the JS implementation (`StatementTokenizer`,
//! `LanguageValueParser`, `LanguageParser`, `FlanParser`, `IgnoredResults`,
//! `OwnDeclarationUses`, and `UnusedBindings`).

mod ast_from_value;
mod check;
mod class_checks;
mod completion;
mod doc_section;
mod lexer;
mod lower;
mod parser;
mod vat_mains;

pub use ast_from_value::{
    check_core_node_for_ast, check_no_project, expr_from_value, module_from_value, node_from_value,
    path_of_program_value, program_from_value, program_from_value_at,
    program_from_value_with_stand_ins,
};
pub use check::{
    BindingError, BindingInfo, BindingKind, CoreCheckOptions, CoreCheckProblem, ScopeBindings,
    check_core_bindings, check_core_program, check_core_syntax, check_core_syntax_with_origin,
    check_core_unbound, core_binding_problems, core_syntax_problems, first_use_spans,
    locating_span,
};
pub use lower::{
    COMMAND_LINE_PRELUDE_NAMESPACES, LoweredRepl, UNIVERSAL_PRELUDE_CLASS_NAMES,
    UNIVERSAL_PRELUDE_SOURCE, command_line_prelude_imports, free_vars_of_expr, lower_program,
    lower_repl_program, prelude_scope_bindings,
};
pub use parser::{
    ParseError, ParseMode, ParseOptions, parse_imports, parse_imports_string, parse_program,
    parse_program_string_with_options, parse_program_with_options, reference_text_of,
    variable_text_of,
};
pub use vat_mains::{
    EMIT_NAME, MAIN_NAME, VatProgram, check_vat_program, declares_main, free_variable_occurrences,
    init_error, init_error_for_flags, is_top_level, vat_program_of,
};
