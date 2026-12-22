flan-cmd
========

Native `flan` CLI binary (`out/flan-rust/flan`), implementing `--eval`,
`--tty`, file and stdin (`-`) execution, `--help`, `--version`, exit codes
`0`/`1`/`2`/`141` and program-requested `intrinsics.exit.break([status])`
(`0..=255`), Unix terminal width (`TIOCGWINSZ`) and `select()`-based OSC 11 /
DA1 background-color queries (with a 1-second deadline), and an interactive
session.

* `main`: CLI option parsing, batch execution, and interactive session loop.
* `streams`: unified host `StandardStreams` policy matching
  `src/flan-js/cli-common/export/StandardStreams.js` (held-back `stdout` in
  batch mode, quiet exit `141` on `EPIPE` after delivering any waiting write to
  the other healthy stream, and catchable `StreamWriteFailed` or unlocated exit
  `1` on other write/flush failures).
* `editor`: raw-mode single-line terminal editor supporting cursor movement,
  `Home`/`End`, `Ctrl-A`/`E`/`K`/`U`/`W`/`L`, `Backspace`/`Delete`, `Ctrl-D`,
  `Up`/`Down` entry history, CRLF deduplication, full-line redraw for wide
  characters and combining marks, and safe dropping of unrecognized escape
  sequences.
* `terminal`: `TIOCGWINSZ` column width, OSC 11 / DA1 background-color query,
  raw-mode termios management (restoring exact `c_lflag` without leaving
  `PENDIN` set), and async-signal-safe terminal restoration.
* `usage`: CLI `--help`, version, and interactive `/help` text.

## Interactive session behavior and limitations

When an interactive session starts on a terminal, it switches `stdin` into raw
mode before resolving stream styles (including any OSC 11 background-color query
against `/dev/tty`) and printing the banner, so typed-ahead input arriving as
the reply ends is never echoed before the banner; fatal signals during the query
still restore the original cooked terminal settings, and any typed-ahead bytes
read alongside the reply are preserved for the prompt.

Where `TERM` is `dumb`, or `stdout` is not a terminal, the session leaves the
terminal in line mode and reads whole lines. In the latter case, `SIGINT` is not
caught, so that `Ctrl-C` ends the session.

The interactive session does not yet implement:

* Multi-line editing with `Opt-Enter` or bracketed paste.
* Interrupting a running evaluation or printing with `Ctrl-C`.
* `Ctrl-Z`, and `Opt-Backspace`.
* Moving over and deleting a grapheme cluster as one character: it takes each code
  point of one by itself.
* Words as the manual has them: it takes a word to be anything between white
  space.
* Doing nothing for `Tab`, which it inserts, and showing a tab at its width.
* Showing part of an entry of more rows than the terminal has, and following a
  change of the terminal's size.

## References

* `docs/tools/flan.md`: `flan` CLI specification.
* `src/flan-system/skeletons/core/base/OutputStream.flan`: "Writes which fail"
  specification.
* `src/flan-js/flan-cmd/`: JavaScript reference implementation (`FlanCmd.js`,
  `FlanRunner.js`, `FlanRepl.js`).
* `src/flan-js/cli-common/export/StandardStreams.js`: standard stream error
  policy.
* `src/flan-js/cli-node/`: Node host I/O, terminal query, and interactive
  session driver (`NodeIo.js`, `TerminalQuery.js`, `NodeRepl.js`).
