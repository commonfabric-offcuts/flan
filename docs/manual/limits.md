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
| An identifier is 1 to 100 characters: an ASCII letter, then ASCII letters and digits. | [Identifiers](./data-model/README.md#identifiers) |
| A tag has at most 10 components, the prefixes and the name counted together. | [Tags](./data-model/README.md#tags) |
| Each component of a tag is at most 100 characters, the identifier limit. | [Tags](./data-model/README.md#tags) |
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
| An FVAL1 float literal that would round to an infinity, or a nonzero one that would round to zero, is refused. | [`float`](./data-model/float.md#fval1-syntax) |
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

Past each bound below, a value is refused with an error of its own, as each
entry says. When the heap is exhausted instead, the run ends with status
`134`. Either way, output already written for earlier values stays written,
as for any [error](./fvi/README.md#errors-and-exit-status).

### Stated guarantees

This implementation states exactly the FVJ1 floors as its guarantees: see
[implementation guarantees](./formats/fvj1.md#implementation-guarantees).
On the host above, each is met with room to spare: a string of 2^24 code
points outside the Basic Multilingual Plane reads from FVJ1 and writes back
as FVJ1 in under a second and about 340 MiB; a byte sequence of 2^24 bytes,
in under a second and about 210 MiB; an array of 2^24 holes, in a fraction of a
second and no more memory than `fvi` starts with (about 65 MiB); and an
integer of 2^24 bits reads from an FVAL1 hex literal, writes as FVJ1, and
reads back from FVJ1, each in under a second. Depth is guaranteed by its
own limit: see [nesting depth](#nesting-depth).

### Nesting depth

* **The limit.** A value nests at most 1,024 levels deep: 2^10, exactly the
  depth this implementation guarantees for FVJ1. A value's depth is counted
  as that guarantee counts it: each array, record, and instance is a level,
  an instance's payload one level further in (so an instance whose payload
  is an array or a record is two levels), and anything else is no level,
  however it is written. `1` is 0 levels deep, `[]` 1, `[[]]` 2, and
  `#Error@1 { message: "x" }` 2.
* **Reading.** A reader counts levels as it reads, and refuses the token that
  opens one past the limit, as a syntax error located there: `Nesting too
  deep: more than 1024 levels.` In JSON and JSONC, each array and object is
  a level. In FVAL1, a [primitive
  form](./data-model/README.md#primitives-and-the-primitive-form) opens a
  level too, and so does the array or record written as its payload, so
  that a primitive inside the deepest container a value can have may be
  written in the form: these two levels may be past the limit, and no level
  inside them may. In FVJ1, an escape (`/object` or `/quote`),
  a tagged form's object, and a `/hole` object are levels of the JSON and
  not of the value, so the JSON is read to as deep as that of a value
  within the limit can be (2,050 levels: twice the limit, and two more) and
  the value's levels are counted as it is decoded; a container past the
  limit is refused at its JSON, unless the JSON is deeper still, when the
  JSON past those 2,050 levels is refused first.
* **Programs.** A Flan program is held to the same limit, and its
  parenthesized expressions and the parts of its constructions are levels
  too: `((x))` is 2 levels deep, and `[([(x)])]` 4. A construction that would
  make a value past the limit (as one around a variable can) is refused as a
  runtime error with the same message. `globals` holds each of `fvi`'s
  arguments three levels in, so an argument is at most 1,021 levels deep,
  and a deeper one is a usage error: `argument #1: Nesting too deep: more
  than 1021 levels.`
* **Values in memory.** A container past the limit cannot be made at all: the
  library refuses to construct it. So the writers, hashing, and comparison are
  never given one.
* **The call stack.** Reading, writing, hashing, comparison, and evaluation
  each take some of the engine's call stack per level. On every path, the
  stack holds at least 1.5 times the limit, and most hold twice it or more:
  measured with Node's and Chromium's default stacks, the least room is for
  a Flan program of instances each the payload of the next in parentheses
  (about 1,600 levels), FVAL1 primitive forms each the payload of the next,
  and the FVJ1 writing of nested records (each about 1,700). A program using
  the library from deep in a recursion of its own can leave less; if the
  stack runs out within the limit, the overflow is refused as `Nesting too
  deep: the call stack ran out.`, a syntax error located where a reader
  stopped, or a runtime error.
* **Time and memory.** A value at the limit costs what its text does: one of
  1,024 levels reads, writes, and hashes in a few milliseconds.

### Sizes

* **Memory per value.** A series is read in memory bounded by its longest
  value (see [reading a series of
  values](./fvi/README.md#reading-a-series-of-values-the-default)): a 100 MB
  series of small values reads in about 140 MiB.
* **A single long token.** A string literal, a run of hex or base64 digits
  in a `[: :]` form or an FVJ1 state, or an integer literal is read in time
  and memory in proportion to its length: the heap grows by at most a few
  bytes per character of the text while it is read: about 1.5 for a string
  of ASCII characters, 2.5 for an unbroken run of digits in a `[: :]` form
  or an FVJ1 `Bytes@1` state, and up to 6 otherwise (for a string dense with
  escapes, for digits broken up by whitespace, or for an FVJ1 `BigInt@1`
  state, which is converted through hex digits). A 64 MB token of any of
  these kinds reads in at most a few seconds and under 1 GiB. Every token is
  bounded by the engine's strings, and an integer literal also by its
  `bigint`s (below). An unterminated
  string that runs on through a large input is reported as `Unterminated
  string.` at the end of the input if the input ends before the literal
  passes the bound on strings, and is refused as too long, as soon as it
  passes it, if not.
* **Strings.** The engine's strings hold at most 536,870,888 UTF-16 code
  units, about 537 million, and every string here is held to that bound:
  * A token whose text would be longer is refused, as a syntax error
    located at the token's start: `Token too long: more than 536870888
    UTF-16 code units.` For a string literal, the text is the literal as
    written, quotes and escapes included, so the longest value of a literal
    dense with escapes is shorter: 268,435,443 `\n` escapes read, and one
    more is refused.
  * The digits of a `[: :]` form, which are taken together, are refused past
    the same length, located at the run of digits that passes it:
    `Payload too long: more than 536870888 digits.`
  * Text read as one string (with `--read-format=string:whole-file`, a line
    with `string:multi`, or a program with `--load-from`) is refused as soon
    as that much has been read: `Text too long: more than 536870888 UTF-16
    code units.` (for a program, as a usage error).
  * A value whose written text would be longer is refused before any of it
    is written: `Cannot write the value: its text would be more than
    536870888 UTF-16 code units.` A string's escapes are made a slice at a
    time, so a string dense with them is written in time and memory in
    proportion to its length: 150 million newlines write as FVAL1 or JSON
    in about 10 seconds and 1.8 GiB. A `bytes` value is written as two hex
    digits per byte in FVAL1 and as four base64 digits per three bytes in
    FVJ1, so it is refused past about 268 million bytes as FVAL1 and about
    402 million as FVJ1: one of 150 million bytes writes as FVAL1 in about
    a second and 1.3 GiB, and one of 300 million is refused as FVAL1 and
    writes as FVJ1 in about 2 seconds and 2.1 GiB.

  A string literal of 536,870,886 ASCII characters reads in about a second
  and 1.2 GiB, and one of 2^27 code points outside the Basic Multilingual
  Plane, in about 5 seconds and 1.2 GiB; a longer one is refused after
  about 700 MiB.
* **Arrays.** An array holds at most 2^32 - 1 (4,294,967,295) elements,
  holes included, the most a JavaScript array holds. A longer array is
  refused, as a syntax error located at the hole count or element that
  would make it, or (for a construction) as a runtime error: `Array too
  long: more than 4294967295 elements.` A run of holes costs the same
  however long it is, so an array of 2^32 - 1 holes reads, writes, and
  hashes in a fraction of a second; what an array costs is in proportion to
  its elements and its runs of holes. A million integers, read and written
  compact, take about 1.3 seconds and 290 MiB; the same after one run of
  2^30 holes, about 2.2 seconds and 370 MiB (the engine stores an array
  with a run that long as a dictionary, which takes more time and memory
  per element); and each after a run of three holes, about 2.7 seconds and
  490 MiB.
* **Integers.** The engine's `bigint` holds at most 2^30 bits, about 323
  million decimal digits, and every integer's magnitude here is held to
  that bound. A larger integer is refused, as a syntax error located at its
  literal or FVJ1 state: `Integer too large: more than 1073741824 bits.` A
  hex or binary literal or an FVJ1 state is refused before it is converted
  where its count of digits or bytes shows it to be too large, as a hex
  literal of more than 2^28 significant digits does; a binary literal meets
  the bound on tokens first, at about 537 million bits. A decimal literal
  is refused as the engine refuses to convert it, which V8 does past
  318,767,104 digits, a little short of the bound. A hex literal of 2^28
  digits (2^30 bits) reads in about 3 seconds and 1.3 GiB; a decimal literal
  is slower to convert, and one of 10 million digits reads in about 4
  seconds and 150 MiB.
* **Heap and engine bounds met first.** A few paths meet other bounds
  before these. Writing a string with color (`--tty-color=on`) takes about
  100 bytes of heap per character, so that one of 64 million characters
  exhausts the heap. And an error message that quotes a token in full
  cannot be made for a token within a few dozen code units of the bound on
  strings, and ends with `RangeError: Invalid string length`.

### `fvi` options and the terminal

* **`--tty-width`.** 50 through 1000 columns: see [the output
  width](./fvi/fvi-tty.md#the-output-width).
* **Colors.** A palette's `xterm<N>` index is `0` through `255`, and an RGB
  color has exactly three or six hex digits: see [palette
  overrides](./fvi/fvi-tty.md#palette-overrides).
* **The terminal query.** With `--tty-color-mode=auto`, `fvi` waits up to one
  second for a terminal that answers neither query: see [the color
  mode](./fvi/fvi-tty.md#the-color-mode-and-the-default-palettes).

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
