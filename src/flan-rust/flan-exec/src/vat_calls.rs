//! The calls into vats which are running, for a host which holds back output. A failure to write
//! text has to be raised in the vat which printed it, so the host has to know in which call each
//! text was printed.
//!
//! The evaluator notes each call as it begins and ends, which has to cost next to nothing, since
//! most calls print nothing. So this is the state of the thread which evaluates, as the calls are.

use std::cell::RefCell;

use crate::runtime_value::StreamWriteError;

/// A call into a vat, or [`CallId::NONE`] for what runs outside any. A later call's is greater.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct CallId(u64);

impl CallId {
    /// That of no call.
    pub const NONE: Self = Self(0);
}

/// What a host holds back output with.
pub trait HeldOutput {
    /// Writes out what is held, and raises any failure to write text of the current call
    /// ([`current_call`]).
    fn write_out(&self) -> Result<(), StreamWriteError>;
}

struct RunningCall {
    id: CallId,
    /// Whether what holds back output has to write it out at the call's end.
    has_output: bool,
}

struct RunningCalls {
    last_id: u64,
    /// The calls, each inside of the one before it. So their ids ascend.
    calls: Vec<RunningCall>,
}

thread_local! {
    static RUNNING: RefCell<RunningCalls> = const {
        RefCell::new(RunningCalls { last_id: 0, calls: Vec::new() })
    };
}

/// Notes that a call into a vat begins.
pub(crate) fn begin_call() {
    RUNNING.with_borrow_mut(|running| {
        running.last_id += 1;
        running.calls.push(RunningCall {
            id: CallId(running.last_id),
            has_output: false,
        });
    });
}

/// Notes that the innermost call ends, and returns whether output has to be written out then.
pub(crate) fn end_call() -> bool {
    RUNNING.with_borrow_mut(|running| running.calls.pop().is_some_and(|call| call.has_output))
}

/// Returns whether output has to be written out at the end of the innermost call.
pub(crate) fn current_call_has_output() -> bool {
    RUNNING.with_borrow(|running| running.calls.last().is_some_and(|call| call.has_output))
}

/// Returns the innermost call which is running.
pub fn current_call() -> CallId {
    RUNNING.with_borrow(|running| running.calls.last().map_or(CallId::NONE, |call| call.id))
}

/// Returns the call which text printed in a call is of: that one, or if it has ended, the
/// innermost one outside it which hasn't.
pub fn running_call_of(call: CallId) -> CallId {
    // A call which began later than this one, and is running, is inside it, or this one has ended.
    RUNNING.with_borrow(|running| {
        let mut calls = running.calls.iter().rev();
        calls
            .find(|other| other.id <= call)
            .map_or(CallId::NONE, |other| other.id)
    })
}

/// Notes that output has to be written out at the end of the current call, if there is one.
pub fn note_output() {
    RUNNING.with_borrow_mut(|running| {
        if let Some(call) = running.calls.last_mut() {
            call.has_output = true;
        }
    });
}

/// Notes that output has to be written out at the end of the call which a running one has made, and
/// waits for.
pub fn note_output_of_call_from(caller: CallId) {
    RUNNING.with_borrow_mut(|running| {
        if let Some(call) = running.calls.iter_mut().find(|call| call.id > caller) {
            call.has_output = true;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_of_the_innermost_call_which_has_not_ended() {
        assert_eq!(current_call(), CallId::NONE);
        begin_call();
        let outer = current_call();
        begin_call();
        let inner = current_call();
        assert_eq!(running_call_of(inner), inner);
        assert_eq!(running_call_of(outer), outer);
        end_call();
        assert_eq!(running_call_of(inner), outer);
        begin_call();
        let later = current_call();
        assert_eq!(running_call_of(inner), outer);
        assert_eq!(running_call_of(later), later);
        end_call();
        end_call();
        assert_eq!(running_call_of(later), CallId::NONE);
        assert_eq!(running_call_of(CallId::NONE), CallId::NONE);
    }

    #[test]
    fn only_a_call_which_is_noted_has_output() {
        // With no call, there is nothing to note it of.
        note_output();
        begin_call();
        let outer = current_call();
        begin_call();
        begin_call();
        note_output_of_call_from(outer);
        assert!(!end_call());
        assert!(end_call());
        note_output();
        begin_call();
        assert!(!end_call());
        note_output_of_call_from(CallId::NONE);
        assert!(end_call());
    }
}
