flan-cmd
========

Native `flan` CLI binary (`out/flan-rust/flan`), implementing `--eval`,
`--tty`, file and stdin (`-`) execution, `--help`, `--version`, exit codes
`0`/`1`/`2`, Unix terminal width (`TIOCGWINSZ`) and OSC 11 background-color
queries, and an interactive REPL session.

## References

* `docs/manual/flan-cmd/README.md`: `flan` CLI specification.
* `src/flan-js/flan-cmd/`: JavaScript reference implementation (`FlanCmd.js`,
  `FlanRunner.js`, `FlanRepl.js`).
