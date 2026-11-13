Changelog
=========

## Unreleased

* **FVAL1 `bytes` and `hash` syntax**: a byte array is now written
  `#<base>[<digits>]`, and a hash `#<base>[<tag>:<digits>]`, where the base
  is `0x` (hex) or `0b64` (base64url) and is required: `#0x[01ab]`,
  `#0b64[AQID]`, `#0b64[fid1:AQID]`. Whitespace and comments may come
  between the base and the `[`, among the digits, and around the tag's `:`.
  Canonical output is hex for bytes and base64 for hashes, as before:
  `#0x[01ab]` and `#0b64[fid1:AQID]` compact, `#0x[01ab]` and
  `#0b64[fid1: AQID]` indented. The `[: ... :]` form, its `0x`, `0X`, and
  `base64` markers, and the default base for a hash payload are gone. This
  also fixes a round-trip bug: a hash whose base64 payload began with `0x`
  or `0X` was written in a form the reader refused.
* **Empty hashes**: a hash's payload may be empty (`#0b64[fid1:]`), in FVAL1,
  in FVJ1 (`Hash@1` with `"hash":""`), in the data model, and in Flan.
* **Flan hash literals**: a hash literal takes no computed tag or payload
  (`[: (tag): (bytes) :]`); its tag is written out and its payload is digits
  only.
* **FVJ1 hole counts**: a `/hole` count is checked as written. It must be a
  positive integer in digits alone, so `2.0`, `2e0`, and
  `4294967295.0000001` are refused (`` `/hole` must be a positive
  integer. ``), and a count too large for the array limit is refused by its
  digits, not by its rounded value.
* **Library**: `FabricGlobals.from()` refuses a hole in `argv` or `args` at
  the first one, in time that does not depend on the array's length.
* **Flan `void` entries**: a record literal may give `void` as a property's
  value, `{ <key>: void }`, meaning that the record has no property with
  that key. Entries apply in order, and the last for a key wins; such a
  literal is a construction. FVAL1 does not accept it.
* **Memory**: a symbol holds its string directly and an array's storage
  holds exactly its elements, so values take less memory (a symbol 40 bytes
  less, a small array about 110 bytes less). The manual's limits page states
  what values cost in memory and what reading and writing one large value
  takes.
* **Flan line breaks**: outside every delimiter, a line break that is not
  inside a comment ends an expression in an expression list, so programs
  (including `fvi`'s expression argument) are written one expression per
  line. `;` remains for expressions that share a line, and parentheses
  continue an expression across lines.
* **Written text**: a value's written text is held at about a byte per
  character while it is made, not 10 to 12, so reading and writing back the
  manual's 9.5 MB array of records takes about 250 MiB compact and 260 MiB
  indented (about 310 and 390 before), and writing large values of many
  small parts is up to 38% faster. Documents of long strings write 1 to 4%
  slower.
* **Library**: the FVAL1 layout is `Fval1Writer`, a writer over an output
  sink (optionally given a depth limit and a way of writing tags).
  `Fval1Stringifier` and `DebugStringifier` are classes of static methods
  only, and `DebugStringifier` is not a subclass of `Fval1Stringifier`.

## 0.1.0 (2026-10-31)

The first versioned release: the JavaScript reference implementation of the
`fabrival` library and the `fvi` CLI tool, with the manual as the authority
for everything below.

* **FVAL**, the Fabric Value syntax: every `FabricValue` type, including
  instances `[: :]`, primitives `[= =]`, bytes and hashes `[# #]`, holes, and
  comments; the optional `fval1:` prefix; canonical simple-indented and
  compact output forms.
* **Formats**: FVJ1 (the Common Fabric JSON wire format), and JSON and JSONC
  in both directions, with `--write-format=<format>[:<variants>]`. Non-JSON
  types are refused rather than converted ("Death before confusion!").
* **Hashing**: `.hash` and `.hashUsing()`, with `fid1` built in and other
  algorithms registered through `Fabrival.init()`.
* **Expressions**: bracket, getter, and method steps over `value`, a literal,
  or a parenthesized expression; `;`-separated lists; `--read=nothing` for
  evaluating without input.
* **Terminal output**: colored output with light and dark default palettes,
  background detection, user palettes inline or from a file, width, right
  margin, border, and wrapping with a continuation marker; display width by
  grapheme cluster, with `.displayWidth` on strings.
* **Delivery**: `fvi` as a Node program and as a standalone binary; the
  library for Node and browsers.
* **Conformance suite**: 2327 cases in a shell-based format that any
  implementation can run, including the imported Common Fabric fixtures.
