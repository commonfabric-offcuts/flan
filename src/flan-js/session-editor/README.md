@this/session-editor
====================

The editor of an interactive `flan` session's entries: what the keys do, the
entries before, and how an entry is drawn on the terminal. Runtime-neutral, like
the rest of the library: it reads and writes nothing itself. `@this/cli-node`'s
`NodeRepl` does that for it.

The manual's `docs/manual/flan-cmd/README.md`, "Keys and editing", specifies
what it does.

* `KeyReader` reads what a terminal sends as keys, by what each does.
* `EntryEditor` applies the keys to an entry and draws it, by these private
  classes:
  * `EntryBuffer`, the entry's text and the cursor in it.
  * `EntryHistory`, the entries before it which it keeps.
  * `EntryLayout`, the rows which an entry takes on a screen of some width, by
    the width of each of its cells (`EntryCells`), which `@this/text-width`
    measures.
  * `EntryView`, the drawing of those rows.
* `LineReader` and `LineEntry` stand in for those two where the terminal does the
  editing, in line mode.

Either reader drops the terminal's late replies to the background query
(`LateReply`).

`test/TestScreen.js` is a model of a terminal's screen, for tests of what an
entry looks like, however it is drawn.

## References

* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)
  document: the sequences which keys send, `modifyOtherKeys`, and bracketed
  paste; and the cursor movements and erasures which a drawing uses.
