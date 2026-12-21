//! Hand-written lexer, parser, and static scope checker for the Flan language.

mod check;
mod lexer;
mod parser;

pub use check::{BindingInfo, BindingKind, ScopeBindings, check_program};
pub use lexer::is_incomplete_input;
pub use parser::{MAX_PARSE_DEPTH, ParseError, ParseMode, parse_program};
