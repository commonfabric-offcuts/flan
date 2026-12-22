//! What an argument list allows: a call's, a template's hole's, and a braced
//! `throw`'s. The parser tells an [`ArgRules`] of each argument as soon as it is
//! known what kind the argument is, before the rest of it is read, so that an
//! argument which may not be there is the error reported, whatever is wrong
//! with what follows (`ArgRules` and its subclasses in the JS reference).

use std::collections::HashSet;

use flan_util::{Wtf8String, content_of_wtf8, list_of};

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
    Named(&'k Wtf8String),
    /// `(<expression>): ...`.
    Computed,
    /// `...: <expression>`.
    Spread,
}

/// The keyword arguments of a braced `throw` which it does not take. The error
/// for them names every one of them, so the parser reads on from the first, and
/// reports it at the end, or in place of any other error it meets first.
pub(super) struct WrongKeywords {
    names: Vec<Wtf8String>,
    /// Where the first is, once there is one.
    pos: usize,
}

/// The state of one argument list, as far as what it allows next.
pub(super) struct ArgRules {
    kind: ArgListKind,
    keys: HashSet<Wtf8String>,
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
        if matches!(rules.kind, ArgListKind::Throw { .. }) {
            let wrong = match form {
                KeywordForm::Named(key) if matches!(key.as_str(), Some("cause" | "stack")) => None,
                KeywordForm::Named(key) => Some(key.clone()),
                KeywordForm::Computed => Some(Wtf8String::from("(...):")),
                KeywordForm::Spread => Some(Wtf8String::from("...:")),
            };
            if let Some(name) = wrong
                && let Some(all) = self.wrong_keywords.last_mut()
            {
                if all.names.is_empty() {
                    all.pos = pos;
                }
                if !all.names.contains(&name) {
                    all.names.push(name);
                }
            }
        }
        rules.had_keyword = true;
        if let KeywordForm::Named(key) = form
            && !rules.keys.insert(key.clone())
        {
            return Err(self.syn_msg(
                pos,
                format!(
                    "Cannot give the keyword argument `{}` twice.",
                    content_of_wtf8(key)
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
        self.wrong_keywords.push(WrongKeywords {
            names: Vec::new(),
            pos: 0,
        });
    }

    /// Checks the arguments of a braced `throw` at their end.
    pub(super) fn end_throw_args(&mut self) -> Result<(), ParseError> {
        let wrong = self.wrong_keywords.pop().expect("balanced braced throws");
        match self.wrong_keywords_error(&wrong) {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Gets the error to report, given one which ends the parse: an error in the
    /// keywords of a braced `throw` which was being read, the outermost with one,
    /// is an earlier one.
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

    fn wrong_keywords_error(&self, wrong: &WrongKeywords) -> Option<ParseError> {
        if wrong.names.is_empty() {
            return None;
        }
        Some(self.syn_msg(
            wrong.pos,
            format!(
                "Cannot use {} in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.",
                list_of(&wrong.names, "and")
            ),
        ))
    }
}
