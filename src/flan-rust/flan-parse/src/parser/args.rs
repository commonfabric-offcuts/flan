//! What an argument list allows: a call's, a template's hole's, and a braced
//! `throw`'s. The parser tells an [`ArgRules`] of each argument as soon as it is
//! known what kind the argument is, before the rest of it is read, so that an
//! argument which may not be there is the error reported, whatever is wrong
//! with what follows (`ArgRules` and its subclasses in the JS implementation).

use std::collections::{BTreeSet, HashSet};

use flan_util::{FlanStringAtom, list_of_shown, lone_name_text_of_atom};

use super::{ParseError, Parser};

/// What the arguments are of.
#[derive(Clone, Copy)]
pub(super) enum ArgListKind {
    /// A call, a method call, or a message.
    Call,
    /// A template's hole: one value, then keyword arguments.
    Hole {
        /// Where the hole starts.
        start: usize,
    },
    /// A braced `throw`: its problem, then `cause` and `stack`.
    Throw {
        /// Where the word `throw` is.
        kw_pos: usize,
    },
}

/// What a positional argument is.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum PositionalKind {
    Value,
    Spread,
    Optional,
}

/// How a keyword argument gives its keyword.
#[derive(Clone, Copy)]
pub(super) enum KeywordForm<'k> {
    /// `<name>: ...`, or a shorthand.
    Named(&'k FlanStringAtom),
    /// `(<expression>): ...`.
    Computed,
    /// `...: <expression>`.
    Spread,
}

/// The keyword arguments of a braced `throw` which it does not take. The error
/// for them names all of them, so the parser goes on after the first. It
/// reports that error at the end, or if it finds another error before then, in
/// place of that one.
#[derive(Default)]
pub(super) struct WrongKeywords {
    /// The keys of those which have one.
    keys: BTreeSet<FlanStringAtom>,
    /// Whether there has been a computed keyword, which has no key.
    had_computed: bool,
    /// Whether there has been a keyword spread, which has no key.
    had_spread: bool,
    /// Where the first of them all is, or `None` for none so far.
    first_pos: Option<usize>,
}

/// The state of one argument list, as far as what it allows next.
pub(super) struct ArgRules {
    kind: ArgListKind,
    keys: HashSet<FlanStringAtom>,
    had_keyword: bool,
    had_value: bool,
}

impl ArgRules {
    pub(super) fn new(kind: ArgListKind) -> Self {
        Self {
            kind,
            keys: HashSet::new(),
            had_keyword: false,
            had_value: false,
        }
    }
}

const HOLE_NO_VALUE: &str = "A template hole must begin with its value.";
const THROW_NO_PROBLEM: &str = "A braced `throw` must begin with its problem.";

impl Parser<'_> {
    /// Checks a positional argument whose first token has just been read.
    pub(super) fn positional_arg_at(
        &self,
        rules: &mut ArgRules,
        kind: PositionalKind,
        pos: usize,
    ) -> Result<(), ParseError> {
        match rules.kind {
            ArgListKind::Call => {
                if rules.had_keyword {
                    return Err(self.syn_msg(
                        pos,
                        "Cannot put a positional argument after a keyword argument.",
                    ));
                }
            }
            ArgListKind::Hole { start } => {
                if rules.had_value {
                    return Err(self.syn_msg(
                        start,
                        "A template hole holds one value, then any keyword arguments.",
                    ));
                } else if kind == PositionalKind::Spread {
                    return Err(
                        self.syn_msg(pos, "Cannot use a spread as a template hole's value.")
                    );
                }
            }
            ArgListKind::Throw { kw_pos } => {
                if rules.had_value {
                    return Err(self.syn_msg(
                        kw_pos,
                        "A braced `throw` holds one problem, then any keyword arguments.",
                    ));
                } else if kind != PositionalKind::Value {
                    return Err(self.syn_msg(kw_pos, THROW_NO_PROBLEM));
                }
            }
        }
        rules.had_value = true;
        Ok(())
    }

    /// Checks a keyword argument whose keyword has just been read.
    pub(super) fn keyword_arg_at(
        &mut self,
        rules: &mut ArgRules,
        form: KeywordForm<'_>,
        pos: usize,
    ) -> Result<(), ParseError> {
        match rules.kind {
            ArgListKind::Call => {}
            ArgListKind::Hole { .. } | ArgListKind::Throw { .. } => {
                self.check_arg_list_value(rules)?;
            }
        }
        let takes = match (rules.kind, form) {
            (ArgListKind::Throw { .. }, KeywordForm::Named(key)) => {
                matches!(key.as_ascii(), Some("cause" | "stack"))
            }
            (ArgListKind::Throw { .. }, _) => false,
            _ => true,
        };
        if !takes && let Some(wrong) = self.wrong_keywords.last_mut() {
            match form {
                KeywordForm::Named(key) => {
                    wrong.keys.insert(key.clone());
                }
                KeywordForm::Computed => wrong.had_computed = true,
                KeywordForm::Spread => wrong.had_spread = true,
            }
            wrong.first_pos.get_or_insert(pos);
        }
        rules.had_keyword = true;
        if let KeywordForm::Named(key) = form
            && !rules.keys.insert(key.clone())
        {
            return Err(self.syn_msg(
                pos,
                format!(
                    "Cannot give the keyword argument `{}` twice.",
                    lone_name_text_of_atom(key)
                ),
            ));
        }
        Ok(())
    }

    /// Checks that a hole or a braced `throw` has the value it begins with.
    fn check_arg_list_value(&self, rules: &ArgRules) -> Result<(), ParseError> {
        match rules.kind {
            ArgListKind::Hole { start } if !rules.had_value => {
                Err(self.syn_msg(start, HOLE_NO_VALUE))
            }
            ArgListKind::Throw { kw_pos } if !rules.had_value => {
                Err(self.syn_msg(kw_pos, THROW_NO_PROBLEM))
            }
            _ => Ok(()),
        }
    }

    /// The error of an argument list with nothing in it, if it is one.
    pub(super) fn check_empty_arg_list(&self, kind: ArgListKind) -> Result<(), ParseError> {
        self.check_arg_list_value(&ArgRules::new(kind))
    }

    /// Notes that the arguments of a braced `throw` begin.
    pub(super) fn begin_throw_args(&mut self) {
        self.wrong_keywords.push(WrongKeywords::default());
    }

    /// Checks the arguments of a braced `throw` at their end.
    pub(super) fn end_throw_args(&mut self) -> Result<(), ParseError> {
        let wrong = self.wrong_keywords.pop().expect("balanced braced throws");
        match self.wrong_keywords_error(&wrong) {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Gets the error to report, given one which ends the parse. If a braced `throw` which was
    /// being read has wrong keywords, those are earlier in the text, so the error is the one for
    /// them (of the outermost such `throw`).
    #[cold]
    pub(super) fn earliest_error(&self, error: ParseError) -> ParseError {
        if !matches!(error, ParseError::Syntax(_)) {
            return error;
        }
        self.wrong_keywords
            .iter()
            .find_map(|wrong| self.wrong_keywords_error(wrong))
            .unwrap_or(error)
    }

    /// Gets the error for the given keywords, if there are any. It names them in
    /// key order, and after them what has no key: a computed keyword, and then a
    /// spread.
    fn wrong_keywords_error(&self, wrong: &WrongKeywords) -> Option<ParseError> {
        let pos = wrong.first_pos?;
        let mut texts: Vec<String> = wrong.keys.iter().map(lone_name_text_of_atom).collect();
        if wrong.had_computed {
            texts.push("(...):".to_owned());
        }
        if wrong.had_spread {
            texts.push("...:".to_owned());
        }
        Some(self.syn_msg(
            pos,
            format!(
                "Cannot use {} in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.",
                list_of_shown(&texts, "and")
            ),
        ))
    }
}
