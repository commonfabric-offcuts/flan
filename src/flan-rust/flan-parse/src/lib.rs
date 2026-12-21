//! Streaming lexer, parser, and iterative static scope checker for the Flan
//! language, based on the JS reference (`StatementTokenizer`,
//! `LanguageValueParser`, `LanguageParser`, `FlanParser`, `IgnoredResults`,
//! `OwnDeclarationUses`, and `UnusedBindings`).

mod check;
mod lexer;
mod parser;

pub use check::{BindingInfo, BindingKind, ScopeBindings, check_program};
pub use lexer::{CookEscapeError, cook_string_escapes};
pub use parser::{ParseError, ParseMode, parse_program, reference_text_of};
