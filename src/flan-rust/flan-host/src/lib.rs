//! Shared CLI host plumbing for `flan` and `fvi`: OS errno codes, platform
//! terminal queries and raw-mode lifecycle, unified standard-stream policy
//! (holding back output, partial lines, closed streams, broken pipes, styles),
//! and host grant construction.
//!
//! Mirrors the division between `@this/cli-common` and `@this/cli-node` in the
//! JS implementation, compiled cleanly for both native Unix/non-Unix hosts and
//! `wasm32-wasip2`.

pub mod errno;
pub mod fvi;
pub mod grants;
mod limited_files;
pub mod run;
pub mod streams;
pub mod terminal;
