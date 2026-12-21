flan-cmd
========

Native `flan` CLI binary (`out/flan-rust/flan`), implementing `--eval`,
`--tty`, file and stdin (`-`) execution, `--help`, `--version`, exit codes
`0`/`1`/`2`, Unix terminal width (`TIOCGWINSZ`) and `select()`-based OSC 11 /
DA1 background-color queries (with a 1-second deadline), and an interactive
session.

## Interactive session behavior and limitations

When an interactive session starts, it resolves stream styles (including any
OSC 11 background-color query against `/dev/tty`) before printing the banner or
switching `stdin` into raw mode, and preserves any typed-ahead input bytes read
alongside the terminal reply so they appear at the prompt.

The interactive session reads one line at a time in non-canonical raw mode when
`stdin` and `stdout` are both terminals (with backspace, `Ctrl-C` line clear /
double-press exit on an empty line, `Ctrl-D` on an empty line, cooked-mode
restoration while entries run and on signals, and `/help` and `/exit` commands).
It does not yet implement:

* Intra-line editing or `Up`/`Down` entry history.
* Multi-line editing with `Opt-Enter` or bracketed paste.
* Interrupting a running evaluation or printing with `Ctrl-C`.

## References

* `docs/manual/flan-cmd/README.md`: `flan` CLI specification.
* `src/flan-js/flan-cmd/`: JavaScript reference implementation (`FlanCmd.js`,
  `FlanRunner.js`, `FlanRepl.js`).
* `src/flan-js/cli-node/`: Node host I/O, terminal query, and interactive
  session driver (`NodeIo.js`, `TerminalQuery.js`, `NodeRepl.js`).
