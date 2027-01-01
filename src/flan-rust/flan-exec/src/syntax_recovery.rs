//! The finding of more than one syntax error in a text, for a check of a program. A
//! parser stops at the first. The system module `sys:syntaxRecovery` gives the text to
//! parse next after each, and says which are to be reported. See JS `SyntaxRecovery`.

use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use flan_data_model::Value;
use flan_fval1::SyntaxError;
use flan_parse::{
    BindingInfo, BindingKind, ParseError, ParseMode, ScopeBindings, lower_program, parse_program,
};
use flan_util::FlanStringAtom;

use crate::compile::{CompileEnv, compile_core_program};
use crate::heap::SessionHeap;
use crate::methods::record_map;
use crate::runtime_value::RuntimeValue;
use crate::session::EvalError;
use crate::source::SourceEntry;
use crate::streams::{FileSystemHandle, NoFileOpener};
use crate::system_iotas;
use crate::system_modules::load_source;
use crate::vats::{VatId, VatTable};
use crate::vm::Vm;

/// Finds the syntax errors in a text after its first, in order. `parse` parses a text as
/// this one was, up to its first syntax error, and looks for nothing else which is wrong
/// with it.
pub(crate) fn later_errors_of<T>(
    text: &str,
    first: &SyntaxError,
    mut parse: impl FnMut(&str) -> Result<T, ParseError>,
) -> Result<Vec<SyntaxError>, EvalError> {
    let mut vat = SystemVat::new();
    let after = vat.recovery_of(text)?;
    let mut result = Vec::new();
    let mut later: Option<SyntaxError> = None;
    loop {
        let next = vat.after(&after, later.as_ref().unwrap_or(first))?;
        if next.is_reported {
            result.extend(later);
        }
        let Some(left) = next.text else {
            return Ok(result);
        };
        match parse(&left) {
            Err(ParseError::Syntax(error)) => later = Some(*error),
            _ => return Ok(result),
        }
    }
}

/// What the module gives after an error.
struct Next {
    is_reported: bool,
    text: Option<String>,
}

/// A vat of its own for the module, with nothing in it which a program could reach.
struct SystemVat {
    heap: SessionHeap,
    vats: VatTable,
}

impl SystemVat {
    fn new() -> Self {
        let mut heap = SessionHeap::new();
        let exit_breaker = heap.alloc_exit_breaker(system_iotas::INTERNAL_ID, VatId::ROOT);
        let files = FileSystemHandle::new(system_iotas::INTERNAL_ID, Arc::new(NoFileOpener));
        let vats = VatTable::new_with_root(0, exit_breaker.id, files, None);
        Self { heap, vats }
    }

    /// Gets what finds the text to parse next, after each error in a text.
    fn recovery_of(&mut self, text: &str) -> Result<RuntimeValue, EvalError> {
        let module = load_source(
            "sys",
            "syntaxRecovery",
            &mut self.heap,
            &mut self.vats,
            VatId::ROOT,
            &HashMap::new(),
            &None,
        )?;
        let module = module.expect("the module is there");
        let recovery_of = record_map(&module).remove(&FlanStringAtom::from("recoveryOf"));
        let recovery_of = recovery_of.expect("the module has it");
        let text = RuntimeValue::Data(Value::string(text));
        let result = self.evaluate("f(text)", [("f", recovery_of), ("text", text)])?;
        Ok(result.expect("the function gives another"))
    }

    /// Gets what there is to do after an error.
    fn after(&mut self, after: &RuntimeValue, error: &SyntaxError) -> Result<Next, EvalError> {
        let number = |n: Option<usize>| {
            let n = n.expect("an error in a text has a place");
            RuntimeValue::Data(Value::int(
                i64::try_from(n).expect("it's of a text in memory"),
            ))
        };
        let values = [
            ("f", after.clone()),
            ("line", number(error.location.line)),
            ("column", number(error.location.column)),
            (
                "message",
                RuntimeValue::Data(Value::string(error.message.as_str())),
            ),
        ];
        let next = self.evaluate("f(line, column, message)", values)?;
        let mut next = record_map(&next.expect("the function gives a record"));
        let is_reported = next.remove(&FlanStringAtom::from("isReported"));
        let text = next.remove(&FlanStringAtom::from("text")).map(|t| match t {
            RuntimeValue::Data(Value::String(text)) => text.to_string_lossy().into_owned(),
            _ => unreachable!("the module gives a string"),
        });
        Ok(Next {
            is_reported: matches!(is_reported, Some(RuntimeValue::Data(Value::Boolean(true)))),
            text,
        })
    }

    /// Evaluates an expression, in which some names are bound.
    fn evaluate<const N: usize>(
        &mut self,
        expression: &str,
        values: [(&str, RuntimeValue); N],
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let values = values.map(|(name, value)| (FlanStringAtom::from(name), value));
        let values = HashMap::from(values);
        let kind = BindingKind::Grant;
        let scope: ScopeBindings = values
            .keys()
            .map(|name| (name.clone(), BindingInfo { kind }))
            .collect();
        let none = ScopeBindings::new();
        let program = parse_program(expression, None, ParseMode::Expression, &none, &scope)
            .expect("the expression is a right one");
        let env = CompileEnv {
            imports: &HashMap::new(),
            prelude: &HashMap::new(),
            grants: &values,
            top_level: &HashMap::new(),
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            top_block_depth: 0,
            module_iota_source: None,
            module_exports: None,
            iota_plan: None,
        };
        let entry = Rc::new(SourceEntry {
            path: None,
            text: None,
        });
        let code = compile_core_program(&lower_program(&program, &[], None), entry, &env);
        let roots: Vec<RuntimeValue> = values.values().cloned().collect();
        let run = Vm::run_root(
            code,
            &mut self.heap,
            &mut self.vats,
            VatId::ROOT,
            false,
            &HashMap::new(),
            &None,
            &roots,
            None,
            None,
        )?;
        Ok(run.value)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use flan_parse::{ParseError, ParseMode, parse_program};

    use super::later_errors_of;

    /// Gets the messages of the syntax errors of a program after its first, and the texts
    /// which are parsed for them.
    fn later_of(text: &str) -> (Vec<String>, Vec<String>) {
        let empty = HashMap::new();
        let path = "p".into();
        let parse =
            |text: &str| parse_program(text, Some(&path), ParseMode::Program, &empty, &empty);
        let Err(ParseError::Syntax(first)) = parse(text) else {
            panic!("the text has a syntax error");
        };
        let mut texts = Vec::new();
        let errors = later_errors_of(text, &first, |left| {
            texts.push(left.to_string());
            parse(left)
        });
        let errors = errors.expect("the module works");
        (errors.iter().map(|e| e.to_string()).collect(), texts)
    }

    #[test]
    fn gives_the_errors_after_the_first() {
        let (errors, texts) = later_of("a(1 1)\n\na(1)\n\na(2 2)\n\na(3)\n\na(\n  = 1)\n");
        assert_eq!(
            errors,
            [
                "p:5:5: Unexpected token `2`; expected `,` or `)`.",
                "p:10:3: Unexpected token `=`; expected an expression.",
            ]
        );
        assert_eq!(texts.len(), 3);
        assert_eq!(texts[0], "\n\na(1)\n\na(2 2)\n\na(3)\n\na(\n  = 1)\n");
        assert_eq!(texts[2], "\n\na(1)\n\n\n\na(3)\n\n\n\n");
    }

    #[test]
    fn goes_on_past_an_error_which_is_not_to_be_reported() {
        assert!(later_of("a(1 1)\n\na(1)").0.is_empty());
        assert!(later_of("a(1 1)\nreturn 1").0.is_empty());
        assert_eq!(
            later_of("a(1 1)\nreturn 1\n\na(1)\n\na(1)\n\na(2 2)").0,
            ["p:8:5: Unexpected token `2`; expected `,` or `)`."]
        );
    }

    #[test]
    fn parses_a_bounded_number_of_times_for_a_long_run() {
        let (errors, texts) = later_of(&"a b\n".repeat(200));
        assert_eq!((errors.len(), texts.len()), (9, 9));
        let (errors, texts) = later_of(&format!("a b\n{}", "return 1\n".repeat(200)));
        assert_eq!((errors.len(), texts.len()), (0, 10));
    }
}
