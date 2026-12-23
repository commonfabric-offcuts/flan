//! Streaming lexer, parser, and iterative static scope checker for the Flan
//! language, based on the JS reference (`StatementTokenizer`,
//! `LanguageValueParser`, `LanguageParser`, `FlanParser`, `IgnoredResults`,
//! `OwnDeclarationUses`, and `UnusedBindings`).

mod check;
mod class_checks;
mod doc_section;
mod lexer;
mod lower;
mod parser;

pub use check::{
    BindingInfo, BindingKind, ScopeBindings, check_program, check_syntax_only,
    check_syntax_only_with_origin,
};
pub use lower::{
    COMMAND_LINE_PRELUDE_NAMESPACES, UNIVERSAL_PRELUDE_CLASS_NAMES, UNIVERSAL_PRELUDE_SOURCE,
    command_line_prelude_imports, free_vars_of_expr, lower_program, prelude_scope_bindings,
};
pub use parser::{
    ParseError, ParseMode, ParseOptions, parse_imports, parse_imports_wtf8, parse_program,
    parse_program_with_options, parse_program_wtf8_with_options, reference_text_of,
};
