//! The stack which evaluation runs on.

use std::io;
use std::thread::{Builder, JoinHandle};

/// How large a stack [`spawn_evaluator`] gives, in bytes. The system sets aside only addresses for
/// it, and memory as it's reached.
const EVALUATOR_STACK_BYTES: usize = 256 << 20;

/// Runs `work` on a new thread, with a stack as large as evaluation may need.
///
/// A host makes its [`Session`](crate::Session) in `work`, and uses it there, since a session
/// can't go from one thread to another. "The Rust evaluator's stack" in
/// `docs/development/implementation-notes.md` has what else that asks of a host, and what one is
/// to do which can't use this.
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
        .spawn(work)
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

    #[test]
    fn evaluator_thread_has_room_which_others_have_not() {
        // This takes over 50 MB, where a thread has 2 MiB if it isn't told.
        let levels = spawn_evaluator(|| descend(50_000)).unwrap().join();
        assert_eq!(levels.unwrap(), 50_000);
    }
}
