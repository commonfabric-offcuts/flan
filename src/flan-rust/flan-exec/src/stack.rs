//! The stack which evaluation runs on. The evaluator is recursive, so how deeply Flan's calls and
//! expressions can nest is bounded by it. Rust can't recover from running out of stack, so the
//! evaluator looks at how much is left as it goes, and stops well before the end.

use std::cell::Cell;
use std::io;
use std::thread::{Builder, JoinHandle};

/// How large a stack [`spawn_evaluator`] gives, in bytes. The system sets aside only addresses for
/// it, and memory as it's reached.
pub const EVALUATOR_STACK_BYTES: usize = 256 << 20;

/// How much stack a thread is taken to have left, in bytes, if nothing has called
/// [`declare_stack`]. That's what `wasmtime` gives a program by default, and less than a thread
/// usually has. It's enough only for a program which doesn't nest deeply.
const ASSUMED_STACK_BYTES: usize = 512 << 10;

thread_local! {
    /// The address at which this thread's evaluation is to stop, if [`declare_stack`] was called.
    static DECLARED_LIMIT: Cell<Option<usize>> = const { Cell::new(None) };
}

#[cfg(test)]
thread_local! {
    /// The lowest address at which this thread has looked how much stack is left.
    static DEEPEST: Cell<usize> = const { Cell::new(usize::MAX) };
}

/// Notes how deep the stack is. (This isn't to be merged into the evaluator, whose frames would
/// then be larger in a test than otherwise.)
#[cfg(test)]
#[inline(never)]
fn note_depth() {
    DEEPEST.set(DEEPEST.get().min(position()));
}

/// Runs `work`, and returns how many bytes of stack evaluation took in it.
#[cfg(test)]
pub(crate) fn stack_taken(work: impl FnOnce()) -> usize {
    DEEPEST.set(usize::MAX);
    let start = position();
    work();
    start.saturating_sub(DEEPEST.get())
}

/// Runs `work` on a new thread, with a stack as large as evaluation may need.
///
/// A host makes its [`Session`](crate::Session) in `work`, and uses it there, since a session
/// can't go from one thread to another. "The Rust evaluator's stack" in
/// `docs/development/implementation-notes.md` states what else a host has to do for that, and what
/// a host is to do if it can't use this.
///
/// # Errors
///
/// Fails if the system can't start the thread, as on WASM, which has none. Then `work` isn't run.
pub fn spawn_evaluator<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> io::Result<JoinHandle<T>> {
    Builder::new()
        .name("evaluator".to_string())
        .stack_size(EVALUATOR_STACK_BYTES)
        .spawn(|| {
            declare_stack(EVALUATOR_STACK_BYTES);
            work()
        })
}

/// Runs a test's `work` as [`spawn_evaluator`] does, and waits for it. For one which nests more
/// deeply than a test's own thread has the stack for.
#[cfg(test)]
pub(crate) fn on_evaluator_stack(work: impl FnOnce() + Send + 'static) {
    let thread = spawn_evaluator(work).expect("the thread starts");
    if let Err(payload) = thread.join() {
        std::panic::resume_unwind(payload);
    }
}

/// Tells the evaluator that this thread has `bytes` of stack left, or close to it. A host calls
/// this near the start of a thread which it evaluates on and which [`spawn_evaluator`] didn't
/// start, and has to if the thread has less than 512 KiB. If it's more than there is, a program
/// which nests deeply enough ends the process.
///
/// On WASM, this is of the stack which the WASM host keeps, and not of the one in the program's
/// own memory. The program can't see how much of the host's it has taken. But it can see that of
/// its own, and the two grow at nearly the same rate: evaluation takes 0.85 to 1.2 bytes of the
/// host's for each of its own, as measured in `wasmtime`. So the evaluator goes by its own, and
/// the quarter which it leaves makes up for the difference.
pub fn declare_stack(bytes: usize) {
    DECLARED_LIMIT.set(Some(limit_for(bytes)));
}

/// How far down the stack evaluation may go.
#[derive(Clone, Copy)]
pub(crate) struct StackLimit(usize);

impl StackLimit {
    /// Returns the limit for evaluation which starts here.
    pub(crate) fn here() -> Self {
        let declared = DECLARED_LIMIT.get();
        Self(declared.unwrap_or_else(|| limit_for(ASSUMED_STACK_BYTES)))
    }

    /// Whether the stack is past the limit.
    #[inline]
    pub(crate) fn is_passed(self) -> bool {
        #[cfg(test)]
        note_depth();
        position() < self.0
    }
}

/// Returns the address at which to stop, with `bytes` left from here. A quarter of them stays, for
/// what the evaluator calls, which doesn't look.
fn limit_for(bytes: usize) -> usize {
    let here = position();
    // On WASM, the program's own stack is at the start of its memory, so this is what's left of it.
    let bytes = if cfg!(target_family = "wasm") {
        bytes.min(here)
    } else {
        bytes
    };
    here.saturating_sub(bytes / 4 * 3)
}

/// Returns where the stack is now, as near as the address of a variable tells.
#[inline(always)]
fn position() -> usize {
    let here = 0u8;
    std::hint::black_box(&raw const here).addr()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Takes at least a KiB of stack for each level, and returns how many there were.
    fn descend(levels: usize) -> usize {
        let block = std::hint::black_box([levels as u8; 1024]);
        if levels == 0 {
            return 0;
        }
        descend(levels - 1) + usize::from(block[0] == levels as u8)
    }

    /// Goes down until the limit is passed, and returns how many levels that took.
    fn descend_to(limit: StackLimit) -> usize {
        let block = std::hint::black_box([0u8; 1024]);
        if limit.is_passed() {
            return 0;
        }
        descend_to(limit) + 1 + usize::from(block[0])
    }

    #[test]
    fn evaluator_thread_has_room_which_others_have_not() {
        // This takes over 50 MB, and a thread has 2 MiB by default.
        let levels = spawn_evaluator(|| descend(50_000)).unwrap().join();
        assert_eq!(levels.unwrap(), 50_000);
    }

    #[test]
    fn limit_is_well_before_the_end_of_what_there_is() {
        let run = |bytes: Option<usize>| {
            let thread = Builder::new().stack_size(2 << 20).spawn(move || {
                if let Some(bytes) = bytes {
                    declare_stack(bytes);
                }
                descend_to(StackLimit::here())
            });
            thread.unwrap().join().unwrap()
        };
        let (assumed, small, whole) = (run(None), run(Some(256 << 10)), run(Some(2 << 20)));
        assert!((1..192).contains(&small), "{small}");
        assert!(small < assumed && assumed < whole, "{assumed} {whole}");
        assert!(whole < 1536, "{whole}");
    }
}
