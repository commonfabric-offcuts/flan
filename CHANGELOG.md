Changelog
=========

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
