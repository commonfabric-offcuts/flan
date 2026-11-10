Limits
======

This page collects in one place the limits that apply to values and to the
texts they are written in. It defines none of them: each entry states a limit
and points to where it is defined or where it comes from.

* [Limits of the data model and formats](#limits-of-the-data-model-and-formats)
  are rules. Every implementation enforces them, and a text or value past one
  is refused, or is written only in a form that can carry it.
* [Limits of this implementation](#limits-of-this-implementation) are the
  bounds of `fabrival` and `fvi` as built here: what the host engine and the
  implementation's structure impose, the ranges of `fvi`'s options, and what
  happens when an input is too large.

## Limits of the data model and formats

### Identifiers and tags

| Limit | Defined in |
|-------|------------|
| An identifier is 1 to 256 characters: an ASCII letter, then ASCII letters and digits. | [Identifiers](./data-model/README.md#identifiers) |
| A tag has at most 10 components, the prefixes and the name counted together. | [Tags](./data-model/README.md#tags) |
| Each component of a tag is at most 256 characters, the identifier limit. | [Tags](./data-model/README.md#tags) |
| A version is a whole number of at least 1, in minimal form, of at most 10 digits. | [Minimal whole numbers](./data-model/README.md#minimal-whole-numbers), [Tags](./data-model/README.md#tags) |
| A tag with a prefix has a version; an instance's tag (a type tag) always does. | [Tags](./data-model/README.md#tags) |
| An unquoted symbol is at most 10 identifiers and a version, under the tag limits. | [`symbol`](./data-model/symbol.md#fval1-syntax), [Tags](./data-model/README.md#tags) |
| An unquoted record key is in the tag syntax, under its limits, or is a minimal whole number of any length. | [`record`](./data-model/record.md#fval1-syntax) |
| FVAL1 and FVJ1 carry an instance only with a type tag, and a hash only with a tag in the tag syntax. | [Tags in interchange](./data-model/README.md#tags-in-interchange) |

A symbol or record key past these limits is still a value, written quoted.
The quoted forms have no length limit of their own.

### Numbers

| Limit | Defined in |
|-------|------------|
| An `integer` has arbitrary precision: no fixed width and no overflow. | [`integer`](./data-model/integer.md#overview-and-semantics) |
| A `float` is an IEEE 754 binary64 value: finite magnitudes from `5e-324` to `1.7976931348623157e+308`, plus `-0.`, the infinities, and `nan`. | [`float`](./data-model/float.md#overview-and-semantics) |
| The four temporal types hold an `integer` count with no fixed range. | [`epochNsec`](./data-model/epochNsec.md#overview-and-semantics), [`epochDay`](./data-model/epochDay.md#overview-and-semantics), [`durationNsec`](./data-model/durationNsec.md#overview-and-semantics), [`durationDay`](./data-model/durationDay.md#overview-and-semantics) |
| A hole run `void * <N>` has `<N>` of at least 1, with no maximum. | [`array`](./data-model/array.md#fval1-syntax) |
| A JSON number too large in magnitude for a double is refused, and one too small rounds to zero. | [JSON reading](./formats/json.md#reading) |
| An FVJ1 number too large for a double is refused, as is the number `-0`. | [FVJ1 reading](./formats/fvj1.md#reading) |
| An FVJ1 integer state is the minimal two's-complement bytes: at least one byte, no needless sign byte. | [FVJ1 reading](./formats/fvj1.md#reading) |
| An FVJ1 hole count is a positive integer. | [FVJ1 reading](./formats/fvj1.md#reading) |

### Text, strings, and symbols

| Limit | Defined in |
|-------|------------|
| Text carried as bytes is well-formed UTF-8, with no byte order mark. | [Text encoding](./formats/fval1/README.md#text-encoding) |
| A `string` holds any code points from `0` through `10ffff`, unpaired surrogates included. | [`string`](./data-model/string.md#overview-and-semantics) |
| A `\u{...}` escape has one or more hex digits, for a code point of at most `10ffff`. | [`string`](./data-model/string.md#fval1-syntax) |
| In a string literal, no ASCII control character appears raw except tab and line breaks. | [`string`](./data-model/string.md#fval1-syntax) |
| An unpaired surrogate appears in text only as a `\u{...}` escape. | [`string`](./data-model/string.md#fval1-syntax) |
| A JSON `\u` escape has exactly four hex digits, and no character below U+0020 appears raw in a JSON string. | [JSON grammars](./formats/json.md#the-grammars) |
| A `symbol`'s string is any string at all, the empty one included. | [`symbol`](./data-model/symbol.md#fval1-syntax) |

### Bytes, hashes, and key pairs

| Limit | Defined in |
|-------|------------|
| Each byte of a `bytes` value is 0 through 255. | [`bytes`](./data-model/bytes.md#overview-and-semantics) |
| Hex digits come in an even number. | [`bytes`](./data-model/bytes.md#fval1-syntax) |
| Base64 digits are canonical: URL-safe alphabet, no padding, leftover bits zero, never one more than a multiple of four. | [`bytes`](./data-model/bytes.md#fval1-syntax), [`hash`](./data-model/hash.md#fval1-syntax) |
| An FVJ1 base64url state may carry RFC 4648 padding, exactly as that RFC writes it, and is otherwise canonical. | [FVJ1 reading](./formats/fvj1.md#reading) |
| A `hash` payload is at least one byte. | [`hash`](./data-model/hash.md#fval1-syntax) |
| A `keyPair` algorithm is a non-empty string. | [`keyPair`](./data-model/keyPair.md#fval1-syntax) |

### Structures

| Limit | Defined in |
|-------|------------|
| A value is a tree: nothing contains itself. | [Values](./data-model/README.md#values) |
| A record has at most one property per key, and a record literal, JSON object, or FVJ1 object naming a key twice is refused. | [`record`](./data-model/record.md#fval1-syntax) |
| An FVJ1 implementation states the sizes it guarantees, each at or above a floor: arrays of 2^24 elements, records of 2^14 members, strings and byte sequences of 2^24, symbol keys of 2^10 code points, depth of 2^10 containers, and (this project's addition) an integer's minimal two's-complement state of 2^21 bytes (2^24 bits). | [Implementation guarantees](./formats/fvj1.md#implementation-guarantees) |

## Limits of this implementation

These are the bounds of the JavaScript implementation, `src/fabrival-js`,
which the standalone `fvi` binary packages. The figures were measured with
that binary, on Node 26 on a 16 GiB macOS host, where Node's default heap
limit is about 4 GiB. Node sizes that limit from the host's memory, and the
stack figures depend on the code, so the figures are approximate and hold
only for such a host.

Past most of these bounds `fvi` does not report a clean error. The engine's
error escapes instead, as a stack trace on stderr, and the run ends with
status `1`, or with status `134` when the heap is exhausted. Output already
written for earlier values stays written, as for any
[error](./fvi/README.md#errors-and-exit-status).

### Stated guarantees

This implementation states exactly the FVJ1 floors as its guarantees: see
[implementation guarantees](./formats/fvj1.md#implementation-guarantees).
On the host above, a string of 2^24 code points outside the Basic
Multilingual Plane exhausts the heap, a byte sequence of 2^24 bytes written
back as FVJ1 comes within a few percent of the heap limit. An integer of
2^24 bits reads from an FVAL1 hex literal in under a second, but writing it
as FVJ1 takes about three minutes.

### Nesting depth

Readers, writers, and the evaluator are recursive, so nesting depth is
bounded by the engine's call stack. Past the bound, the run ends with
`RangeError: Maximum call stack size exceeded`.

| Nesting | Deepest that works |
|---------|--------------------|
| FVAL1 arrays | about 2,000 levels |
| FVAL1 records | about 2,900 levels |
| FVAL1 instances, payload in parentheses | about 1,800 levels |
| FVAL1 instances, array payload | about 1,100 levels (2,200 containers) |
| FVAL1 primitive forms, each the payload of the next | about 1,700 levels |
| JSON and JSONC arrays | about 2,900 levels |
| FVJ1 arrays, read | about 2,900 levels |
| FVJ1 arrays, read and written back as FVJ1 | about 2,700 levels |
| FVJ1 instances, each the state of the next | about 2,200 levels |
| `.hash` of nested arrays | about 2,200 levels |
| A Flan program: a literal of nested arrays | about 1,900 levels |
| A Flan program: nested parentheses | about 1,400 levels |
| A Flan program: nested constructions, as in `[([(...)])]` | about 580 levels |

### Sizes

* **Memory per value.** A series is read in memory bounded by its longest
  value (see [reading a series of
  values](./fvi/README.md#reading-a-series-of-values-the-default)): a 100 MB
  series of small values reads in about 140 MiB.
* **A single long token.** A string literal, an unbroken run of hex digits
  in a `[: :]` form, or an integer literal costs on the order of a hundred
  bytes of heap per character while it is read. A string literal of about
  20 million characters, or a hex run of 32 million digits, exhausts the
  heap: `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap
  out of memory`. So does an unterminated string that runs on through a
  large input, before `Unterminated string.` can be reported.
* **Strings.** The engine's strings hold at most 536,870,888 UTF-16 code
  units, about 537 million. A longer input read as one string
  (`--read-format=string:whole-file`) ends with `RangeError: Invalid string
  length`.
* **Arrays.** An array holds at most 2^27 (134,217,728) elements, holes
  included, the engine's limit on an array's backing store. A longer hole
  run, in FVAL1 or FVJ1, ends with `RangeError: Invalid array length`, after
  some seconds and a few GiB of memory, since each hole is stored.
* **Integers.** The engine's `bigint` holds at most 2^30 bits, about 323
  million decimal digits. An integer literal exhausts the heap well before
  that; one of 10 million decimal digits reads in about 6 seconds and 0.9 GiB.
* **Floats out of range.** An FVAL1 float literal beyond a double's range
  reads as `infinity` or `-infinity`, and one below its smallest magnitude as
  zero, as the engine's conversion rounds it.

### `fvi` options and the terminal

* **`--tty-width`.** A positive integer, as the
  [synopsis](./fvi/README.md#synopsis) says. No upper bound is checked:
  * A width past 2^53 loses precision as it is converted to a number.
  * A width of about 537 million or more, with a palette that pads the [right
    margin](./fvi/fvi-tty.md#the-right-margin), ends with `RangeError: Invalid
    string length`.
  * [Wrapping](./fvi/fvi-tty.md#wrapping) puts at least one grapheme cluster
    and the continuation mark on each piece. So at a content width of 1 or 2
    columns, a piece can be wider than the width.
  * With a [border](./fvi/fvi-tty.md#the-border) at a width of 1, the content
    width is negative, and wrapping does not finish: the run exhausts the
    heap.
* **Colors.** A palette's `xterm<N>` index is `0` through `255`, and an RGB
  color has exactly three or six hex digits: see [palette
  overrides](./fvi/fvi-tty.md#palette-overrides).
* **The terminal query.** With `--tty-color-mode=auto`, `fvi` waits up to one
  second for a terminal that answers neither query: see [the color
  mode](./fvi/fvi-tty.md#the-color-mode-and-the-default-palettes).
* **`--read-format=string` with `multi`.** Splitting takes time that grows
  faster than the length of a line: a 10 MiB line with no newline takes
  about 7 seconds, and a 20 MiB one about 20.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/3-json-encoding.md` section 12: the
  FVJ1 implementation guarantees and their floors, through the
  [FVJ1](./formats/fvj1.md) page. The other limits of the data model and
  formats are this manual's, on the pages each entry links.
* IEEE 754 binary64: the range of a `float`.
* This manual's pages that define the limits collected here: the [data
  model](./data-model/README.md) and its type pages,
  [FVAL1](./formats/fval1/README.md), [FVJ1](./formats/fvj1.md), [JSON and
  JSONC](./formats/json.md), the [`fvi` CLI tool](./fvi/README.md), and its
  [terminal output](./fvi/fvi-tty.md).
* Node and V8: the engine whose stack, heap, string, array, and `bigint`
  limits bound this implementation.
