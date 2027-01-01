flan-cmd
========

Native `flan` CLI binary (`out/flan-rust/flan`), implementing `--eval`,
`--tty`, file and stdin (`-`) execution, `--help`, `--version`, exit codes
`0`/`1`/`2`/`141` and program-requested `intrinsics.exit.break([status])`
(`0..=255`), Unix terminal width (`TIOCGWINSZ`) and `select()`-based OSC 11 /
DA1 background-color queries (with a 1-second deadline), and an interactive
session.

* `main`: CLI option parsing, batch execution, and interactive session loop.
* `streams` (in `flan-host`): unified host `StandardStreams` policy matching
  `src/flan-js/cli-common/export/StandardStreams.js` (held-back `stdout` in
  batch mode, quiet exit `141` on `EPIPE` after delivering any waiting write to
  the other healthy stream, and catchable `IoFailed` or unlocated exit
  `1` on other write/flush failures).
* `editor`: raw-mode multi-line terminal editor (`EntryEditor`, `KeyReader`)
  and canonical line-mode reader (`LineEntry`, `LineReader`) ported from
  `src/flan-js/session-editor/`, supporting `Opt-Enter` / `Shift-Enter`,
  bracketed paste, sliding viewports for entries taller than the terminal,
  grapheme-cluster editing and display width via `flan-text-width`, manual word
  movement and `Opt-Backspace` / `Ctrl-W`, tab-stop and `^X` control rendering,
  window-resize reflow (`SIGWINCH`), bounded entry history, and late OSC 11 /
  DA1 reply filtering.
* `terminal` (in `flan-host`): `TIOCGWINSZ` screen size, OSC 11 / DA1
  background-color query, raw-mode termios and terminal escape-mode management
  (restoring exact `c_lflag` without leaving `PENDIN` set), `SIGWINCH` self-pipe
  notification, and async-signal-safe terminal restoration.
* `usage`: CLI `--help`, version, and interactive `/help` text.

## Interactive session behavior

When an interactive session starts on a terminal, it switches `stdin` into raw
mode before resolving stream styles (including any OSC 11 background-color query
against `/dev/tty`) and printing the banner, so typed-ahead input arriving as
the reply ends is never echoed before the banner; fatal signals during the query
still restore the original cooked terminal settings, and any typed-ahead bytes
read alongside the reply are preserved for the prompt.

Where `TERM` is `dumb`, or `stdout` is not a terminal, the session leaves the
terminal in line mode and reads whole lines. Where `stdout` is a terminal,
`Ctrl-C` interrupts a running evaluation (restoring the pre-entry checkpoint and
marking any interrupted `RewindableInputStream` or `FormatReader` stopped while
keeping plain `stdin` open) or interrupts printing a result (keeping the
completed entry's bindings and `_`), and `Ctrl-Z` suspends with `SIGTSTP` after
restoring terminal settings and resumes cleanly on `SIGCONT`. Where `stdout` is
not a terminal, `SIGINT` is not caught, so that `Ctrl-C` ends the session.

## References

* `docs/tools/flan.md`: `flan` CLI specification.
* `src/flan-system/skeletons/core/base/OutputStream.flan`: "Writes which fail"
  specification.
* `src/flan-js/flan-cmd/`: JavaScript implementation (`FlanCmd.js`,
  `FlanRunner.js`, `FlanRepl.js`).
* `src/flan-js/cli-common/export/StandardStreams.js`: standard stream error
  policy.
* `src/flan-js/cli-node/`: Node host I/O, terminal query, and interactive
  session driver (`NodeIo.js`, `TerminalQuery.js`, `NodeRepl.js`).
* ECMA-262's
  [`String.prototype.trim()`](https://tc39.es/ecma262/#sec-string.prototype.trim):
  what is trimmed from a session's entry.
