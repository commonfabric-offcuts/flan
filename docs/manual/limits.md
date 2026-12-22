Limits
======

This page collects in one place the limits that apply to values and to the
texts they are written in. Each entry states a limit and points to where it is
defined or where it comes from, but for the limits on nesting and recursion,
which this page defines.

The limits are of two kinds:

* The [limits of the data model and
  formats](#limits-of-the-data-model-and-formats) and the [limits of the
  language](#limits-of-the-language) are rules, which every implementation
  keeps exactly as they are stated: the conformance suite pins them, by the
  figures their errors name and by the guarantees it tests, so that an
  implementation which sets one otherwise fails it. A text or value past one is
  an error, or is written only in a form that can carry it, and what one
  guarantees is handled.
* The [limits of this implementation](#limits-of-this-implementation) are the
  JavaScript implementation's own: the bounds of `flan` and `fvi` as built
  here where the conformance suite pins none, which the host engine and the
  implementation's structure impose, and what happens when an input is too
  large. Another implementation sets its own there.

## Limits of the data model and formats

### Identifiers and tags

* An identifier is 1 to 100 characters: an ASCII letter or `_`, then ASCII
  letters, digits, and `_`. Defined in:
  [Identifiers](./data-model/README.md#identifiers).
* A tag has at most 10 components, the prefixes and the name counted together.
  Defined in: [Tags](./data-model/README.md#tags).
* Each component of a tag is at most 100 characters, the identifier limit.
  Defined in: [Tags](./data-model/README.md#tags).
* A version is a whole number of at least 1, in minimal form, of at most 10
  digits. Defined in: [Minimal whole
  numbers](./data-model/README.md#minimal-whole-numbers),
  [Tags](./data-model/README.md#tags).
* A tag with a prefix has a version; a pickle's tag (a type tag) always does.
  Defined in: [Tags](./data-model/README.md#tags).
* An unquoted symbol is at most 10 identifiers and a version, under the tag
  limits. Defined in:
  [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan#fval1-syntax),
  [Tags](./data-model/README.md#tags).
* An unquoted record key is in the tag syntax, under its limits, or is a minimal
  whole number of up to 1024 digits, a symbol's limit. Defined in:
  [`record`](../../src/flan-system/skeletons/core/base/Record.flan#fval1-syntax).
* FVAL1 and FVJ1 carry a pickle only with a type tag, and a hash only with a
  tag in the tag syntax. Defined in: [Tags in
  interchange](./data-model/README.md#tags-in-interchange).

A symbol or record key past these limits is still a value, written quoted,
within a symbol's limit of 1024 code points (below).

### Numbers

* An `int` has no fixed width and no overflow: its magnitude may have any
  number of bits up to the [limit on integers](#arrays-and-integers). Defined
  in:
  [`int`](../../src/flan-system/skeletons/core/base/Int.flan#overview-and-semantics).
* A `float` is an IEEE 754 binary64 value: finite magnitudes from `5e-324` to
  `1.7976931348623157e+308`, plus `-0.0`, the infinities, and `nan`. Defined in:
  [`float`](../../src/flan-system/skeletons/core/base/Float.flan#overview-and-semantics).
* An FVAL1 float literal that would round to an infinity, or a nonzero one that
  would round to zero, is a syntax error. Defined in:
  [`float`](../../src/flan-system/skeletons/core/base/Float.flan#fval1-syntax).
* A hole run <code>hole &#42; <i>N</i></code> has _N_ of at least 1, with no
  maximum of its own: the array it is in is held to the [limit on
  arrays](#arrays-and-integers). Defined in:
  [`array`](../../src/flan-system/skeletons/core/base/Array.flan#fval1-syntax).
* A JSON number too large in magnitude for a double is a syntax error, and one
  too small rounds to zero. Defined in: [JSON
  reading](./formats/json.md#reading).
* An FVJ1 number too large for a double is a syntax error, as is the number
  `-0`. Defined in: [FVJ1 reading](./formats/fvj1.md#reading).
* An FVJ1 integer state is the minimal two's-complement bytes: at least one
  byte, no needless sign byte. Defined in: [FVJ1
  reading](./formats/fvj1.md#reading).
* An FVJ1 hole count is a positive integer written in digits alone, with no
  fraction or exponent. Defined in: [FVJ1 reading](./formats/fvj1.md#reading).

### Text, strings, and symbols

* Text carried as bytes is well-formed UTF-8, with no byte order mark. Defined
  in: [Text encoding](./formats/fval1/README.md#text-encoding).
* A `string` holds any code points from `0` through `10ffff`, unpaired
  surrogates included. Defined in:
  [`string`](../../src/flan-system/skeletons/core/base/String.flan#overview-and-semantics).
* A `\u{...}` escape holds one or more code points, each of one or more hex
  digits and at most `10ffff`. Defined in:
  [`string`](../../src/flan-system/skeletons/core/base/String.flan#fval1-syntax).
* In a string literal, no ASCII control character appears raw except tab, and
  the line breaks that end the lines of a multi-line string. Defined in:
  [`string`](../../src/flan-system/skeletons/core/base/String.flan#fval1-syntax).
* An unpaired surrogate appears in text only in a `\u{...}` escape. Defined
  in:
  [`string`](../../src/flan-system/skeletons/core/base/String.flan#fval1-syntax).
* A JSON `\u` escape has exactly four hex digits, and no character below U+0020
  appears raw in a JSON string. Defined in: [JSON
  grammars](./formats/json.md#the-grammars).
* A `symbol`'s string is any string of at most 1024 code points, the empty one
  included, counted as a string's length is. A record key is a symbol, so it
  is held to the same limit. The limit keeps symbols to names and keys;
  arbitrary text belongs in strings. It is a rule of the data model, so of
  FVAL1, FVJ1, JSON, and Flan alike. Defined in:
  [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan#overview-and-semantics).

### Blobs, hashes, and key pairs

* Each byte of a `blob` value is 0 through 255. Defined in:
  [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan#overview-and-semantics).
* Hex digits come in an even number. Defined in:
  [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan#fval1-syntax).
* Base64 digits are canonical: URL-safe alphabet, no padding, leftover bits
  zero, never one more than a multiple of four. Defined in:
  [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan#fval1-syntax),
  [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan#fval1-syntax).
* An FVJ1 base64url state may carry RFC 4648 padding, exactly as that RFC writes
  it, and is otherwise canonical. Defined in: [FVJ1
  reading](./formats/fvj1.md#reading).
* A `KeyPair@1` algorithm is a non-empty string, where FVJ1 takes one. Defined
  in: [Standard pickle tags](./data-model/standard-pickle-tags.md#keypair1).

### Structures

* A value is a tree: nothing contains itself. Defined in:
  [Values](./data-model/README.md#values).
* A record has at most one property per key, and a record literal, JSON object,
  or FVJ1 object naming a key twice is a syntax error. Defined in:
  [`record`](../../src/flan-system/skeletons/core/base/Record.flan#fval1-syntax).
* An FVJ1 implementation states the sizes it guarantees, each at or above a
  floor: arrays of 2^24 elements, records of 2^14 members, strings and byte
  sequences of 2^24, symbol keys and record keys of 2^10 code points, depth of
  2^9 (512) containers, and an integer's minimal two's-complement state of 2^16
  bytes (2^19 bits). Defined in: [Implementation
  guarantees](./formats/fvj1.md#implementation-guarantees).
* An FVJ1 `Symbol@1` state is at most 2^10 code points, and so is the key of a
  record: each is the format's limit, not only its floor. Defined in:
  [Implementation guarantees](./formats/fvj1.md#implementation-guarantees).

## Limits of the language

These are the limits on depth and on the sizes of values which Flan, its
formats, and `fvi` hold every implementation to, beyond the rules above. A
program can read them as values: `core:implementation`'s
[`limits`](./runtime/implementation.md) holds each limit an implementation
checks (the very figure it checks against), and the guarantees for source
nesting and recursion.

Past a limit on depth or on size, the value or text is an error of its own, as
each entry below states, and each such error ends the run: no `try` catches it
(see [errors past the limits](./flan/errors.md#errors-which-end-the-run)). A
guarantee is a floor, which an implementation need not check: what is deeper
may work or may not. How it fails is the implementation's own (for this
implementation, see [depth on this engine](#depth-on-this-engine)), but it
fails as an engine failure does, which no code in the vat can catch, so that the
vat cannot observe where an implementation's limits fall (see
[determinism](./runtime/README.md#determinism)).

### Nesting depth

* **Reading text.** FVAL1, FVJ1, JSON, and JSONC text is read to 512 levels of
  nesting, counted as levels of the value: each array, record, and pickle is a
  level, so a pickle whose payload is an array or a record is two; a message
  is a level and its arguments another, as the elements of an array and the
  values of a record within it; and no other value is a level (a `quant`
  included). In FVJ1, an escape (`/object`, `/quote`), a `/hole` entry, and a
  standard type's state (that of a standard pickle tag included, and that of
  a `Message@1` but for its arguments) are none, so a value's JSON can nest
  deeper than the value.
  Text nested deeper is a syntax error, located at the token where the level
  past the limit begins (in FVJ1, the `[` or `{` where that value's text
  starts):
  `Nesting too deep: more than 512 levels.` FVJ1 text whose JSON nests deeper
  than any value of 512 levels needs (1,026 levels) is the same syntax error,
  reported as the JSON is read and located where it passes that. The limit is
  on text, not on values: a value nested deeper can be built, as by a Flan
  computed value.
* **Writing text.** FVAL1, FVJ1, and JSON (and so JSONC) are written to the same
  512 levels, counted as each format's reader counts them, so that whatever is
  written reads back. A value nested deeper is a runtime error: `Cannot write
  the value: nesting too deep: more than 512 levels.` (and `fvi` ends with
  status `1`, after the results before it). With `--incremental-writes=off`
  (the default when the output is not a terminal), it is reported before any
  of the value's text is written; with `on`, after the text of the levels
  within the limit (see
  [incremental writing](./fvi/README.md#incremental-writing)). The `debug` form,
  which is never read back, has no limit.
* **Flan programs.** A program's literals are read to the same 512 levels, and
  their levels are counted as FVAL1's are: each array, record, and pickle is a
  level, so a pickle whose payload is in `[...]` or `{...}` is two. A literal
  is a level deeper than the literal it is written in where it is an element
  of that one or a record's value, or where it begins one (the `[0]` of
  `[[0].length]`), and where it is a pickle's payload in `[...]` or `{...}`.
  Any other element or value is an expression, which is no level and does not
  end the count around it: `[x, [x, …]]` has a level for each of its arrays,
  as `[0, [0, …]]` does. A literal anywhere inside such an expression
  (`[([…])]`, `[[0] + […]]`, `[x.f([…])]`), or in a pickle's parenthesized
  payload (`#T@1([…])`), is counted from its own first level, as one outside
  every literal is. A message, which in FVAL1 text is a level and its
  arguments another, is an expression in a program, and so no level. A
  literal of more than 512 levels is the same syntax error, `Nesting too deep:
  more than 512 levels.`, located at the token where the level past the limit
  begins.

  Nesting through what the expression grammar reads, inside a literal or
  outside one (parentheses, an element or a value which is an expression, a
  pickle literal's parenthesized payload, a message's arguments, a spread's
  operand, a method call's or a call's arguments, a bracket form's key, a
  template's hole, a function, a class, a block, an `if`, a `while`, a `try`,
  an operator's operands), is not counted: it is guaranteed to **64 levels**,
  the limit on Flan source nesting, which the conformance suite tests through
  every form that nests. The two are guaranteed each with the other kind of
  nesting shallow: a literal of 512 levels at a program's top level, whose
  elements and values (such as the `x`s of `[x, [x, …]]`) nest a level or two
  themselves, and 64 levels of the expression grammar's forms, with literals of
  a level or two among them (as in `[([…])]`). A program which nests deeply in
  both ways at once, as one with a literal of 512 levels inside 64 levels of
  functions, or inside an expression in another literal of hundreds of levels,
  is past what is guaranteed. So a value nested deeper than 64 levels through
  pickles' parenthesized payloads is read from input or built, not written as
  one literal.
* **Comparing values.** Equality (the comparisons `:==:` and `:!=:`, the
  method `op :==:`, the library's `equals()`, and the methods which compare
  values by equality, such as `.locate()` and `.with()`, which are one
  implementation) and the order (the comparisons `:<=>:`, `:<:`, `:<=:`,
  `:>:`, and `:>=:`, the method `op :<=>:`, and the
  library's `compare()`, likewise one) each go through 512 levels of nesting, counted
  as the readers count them, so that values which can be read and written can be compared.
  Comparing values nested deeper is a runtime error, thrown when the
  comparison reaches the level past the limit: `Cannot compare the values:
  nesting too deep: more than 512 levels.` (and `fvi` ends with status `1`,
  after the results before it). A comparison that is settled above that level
  is not an error, however deep the values: one that finds a difference
  first, or that compares a value with the same value, as [comparisons past
  the limit](#comparisons-past-the-limit) states. The intra-type comparisons
  (`==`, `!=`, `<`, `<=`, `>`, `>=`, and `<=>`, and the methods `op ==` and
  `op <=>`) have the same limit, in the same count: a comparison settled above
  the limit is not an error, by the same rules.

### Comparisons past the limit

A comparison of values nested past the limit on comparing (see [comparing
values](#nesting-depth)) goes only as deep as it must. It takes the two values'
parts in a fixed order, a pair at a time, compares each pair before it takes
the next, and stops as soon as the answer is settled; it is an error only where
it must look into a pair at the level past the limit. So whether such a
comparison is an error depends on that order, and on which parts are the [same
value](#the-same-value).

At each pair of values which a comparison reaches, the two it is given and then
each pair of their parts which it takes, it first settles what it can without
looking into them:

* Two values of different types are not equal, and are in the order of their
  types (see [the order](./data-model/README.md#order)).
* Two arrays, records, pickles, or messages which are the same value are equal.
* Two arrays, records, pickles, or messages at the level past the limit are the
  error.

Otherwise it looks into them. Equality (`:==:`, `:!=:`, the method `op :==:`,
`equals()`, and the methods which compare by equality) takes their parts in
this order, the first value being the left operand or the method's receiver,
and the first difference settles the answer:

* **Arrays.** The lengths, and then the sizes. Then each element of the first
  array, in order of index, its holes passed over: where the second array has a
  hole at that index, the two differ, and otherwise its element there is
  compared with the first's.
* **Records.** The sizes. Then the properties of the two, in step, in key
  order: each pair's keys, and then, where those are the same, their values.
* **Pickles.** The tags, and then the payloads.
* **Messages.** The names, then the positional arguments, an array each, and
  then the keyword arguments, a record each.

The order (`:<=>:`, `:<:`, `:<=:`, `:>:`, `:>=:`, the method `op :<=>:`, and
`compare()`) takes them in this order, and the first difference settles the
answer:

* **Arrays.** Index by index, from `0`, as far as the shorter one goes: where
  both have holes, nothing; where one has a hole, it is before; and where both
  have elements, the two are compared. Then the lengths.
* **Records.** The properties of the two, in step, in key order, each pair's
  keys and then, where those are the same, their values, until one record has
  no more. Then the sizes.
* **Pickles** and **messages.** As for equality.

The intra-type comparisons (`==`, `!=`, `<=>`, `<`, `<=`, `>`, `>=`, and the
methods `op ==` and `op <=>`) are an error for two values of different types,
and for two `quant`s of different units, before they compare anything. Two
arrays, records, pickles, or messages are compared as equality compares them,
by `==` and `!=`, or as the order does, by the others: in the same order, and
each pair of their parts by that comparison (see [the intra-type
comparisons](./data-model/README.md#the-intra-type-comparisons)).

The methods which compare values by equality compare one pair after another,
each as `:==:` does with the value's own element, or its value at a key, first,
and stop where the answer is settled:

* **The search methods of an array.** `.locate()` compares the elements from
  `from` on, in order of index, until one is equal to the item, and
  `.locateLast()` compares every element from `0` up to `from`, in order.
  `.locateSeq()` and `.locateLastSeq()` do the same with each index where the
  run could start, comparing the run's elements with those from there, in
  order, until one differs. `.startsWith()` and `.endsWith()` compare one
  element, and `.startsWithSeq()` and `.endsWithSeq()` the run's elements, in
  order, until one differs.
* **[Changed copies](./data-model/README.md#changed-copies).** `.with()`, and
  arrays' `.overlay()`, compare each value which they set with the one there,
  in the order in which the arguments first set its key or index, until one
  differs or has nothing there to compare with. They compare nothing where an
  array's length changes, nor does `.overlay()` where only one of the arrays
  has elements.

So equality and the order can differ in where they stop, and equality can stop
in another place where the two arrays are the other way round. Here `x` and
`y` are equal, and each is nested 512 levels, so that inside another array,
comparing them reaches the level past the limit:

```console
$ flan
> fn nest(n) { let v = 1; let i = 0; while (i < n) { v = [v]; i += 1 }; => v }
> const x = nest(512)
> const y = nest(512)
> [1, y, hole] :==: [hole, x, 1]
false
> [hole, x, 1] :<=>: [1, y, hole]
@"<"
> [x] :==: [x]
true
> [hole, x, 1] :==: [1, y, hole]
entry7:1:1-30: Cannot compare the values: nesting too deep: more than 512 levels.
Note: Checkpoint restored from before this entry.
```

### The same value

Values have no identity in the data model, and nothing else a program does
tells two equal values apart. But a comparison takes a value compared with the
same value as equal without looking into it, so which values are the same
value decides whether some comparisons past the limit are errors. A value is
the same value as another where it is the one value passed on, and not one made
again:

* What a variable, a constant, or an argument holds, each time it is read, and
  a value as it is passed on: as an argument, as the result of a function or a
  block, or by an operator such as `??`, whose result is one of its operands.
* A part of an array, a record, a pickle, or a message (an element, the value
  of a property, a payload, a message's positional and keyword arguments), as
  the index operator or a getter gives it, which is the value that was put
  there.
* An error's
  [`.problem`](../../src/flan-system/skeletons/core/base/Error.flan#problem),
  [`.stack`](../../src/flan-system/skeletons/core/base/Error.flan#stack), and
  [`.cause`](../../src/flan-system/skeletons/core/base/Error.flan#cause), each
  time it is read, which is the one the error was made with, where a program
  gave it one (to `new`, or in a `throw`).
* What a literal or a method puts into an array, a record, a pickle, or a
  message which it makes, which is held as it is: `[x]` holds `x` itself, and
  `a.append(x)` holds `a`'s elements and `x`.
* The result of a method or an operator whose entry in the reference says that
  it is the value itself, or one of its arguments, as a slice of a whole array
  is, and `x as Array` of an array `x`.

Otherwise, an array, a record, a pickle, or a message which a literal, a
method of a type of the data model or of the intrinsics object, or a data
format's reader makes is a new value, not the same as any other, but for these,
of which it is not promised whether they are the same value or not:

* What one literal gives each time it is evaluated, and likewise one message
  whose arguments are all literals.
* The keyword arguments of messages which have none.
* The records which `intrinsics.record()` makes of no arguments.
* A value which crosses into another vat, and what it is there.

A comparison of such values past the limit may be an error or not. Of the
other types, whose values a comparison never looks into, nothing is promised
but what the first list states: which values are the same matters there only
to `.map()`, whose result is the value itself where each result is the element
it was called with (see [the visiting
methods](./data-model/README.md#the-visiting-methods)).

### Recursion depth

Recursion, in calls of Flan [functions](./flan/functions.md#functions) (a
function calling itself, or functions calling each other), is guaranteed to
**256 calls** deep, from a program's top level, for each of the shapes in the
table below, which the conformance suite tests. How far a function reaches past
that is an implementation's own, and depends on how deeply its call is nested
in its body: the table gives how far this one reaches (see [recursion on this
engine](#recursion-on-this-engine)). The shapes are written as they are
measured, `=>` results included, though the [style guide](./flan/style.md)
would write some of them otherwise.

| Recursion | Deepest that works here |
|-----------|-------------------------|
| `fn f(n) => (n == 0) ? 0 : f(n - 1)` | about 1,140 calls |
| Two functions calling each other, as above | about 1,140 calls |
| `fn f(n) { => (n == 0) ? 0 : f(n - 1) }` | about 920 calls |
| `fn f(n) { => if (n == 0) { => 0 } else { => f(n - 1) } }` | about 770 calls |
| `fn f(n) { if (n == 0) { return 0 }; return f(n - 1) }` | about 750 calls |
| `fn f(n) { if (n == 0) { return 1 }; return n * f(n - 1) }` | about 650 calls |
| `fn f(n) { if (n != 0) { const m = n - 1; return f(m) }; return 0 }` | about 570 calls |
| `fn f(n) { while (true) { if (n == 0) { return 0 }; return f(n - 1) } }` | about 360 calls |

### Arrays and integers

* **Arrays.** An array holds at most 2^32 - 1 (4,294,967,295) elements, holes
  included, the most a JavaScript array holds. A longer array is a syntax error,
  located at the hole count or element that would make it, or (for an array
  literal with an expression in it, the intrinsics object's `emptyArray()`, or
  an array's `.append()` or `.concat()`) a runtime error: `Array too long: more
  than 4294967295 elements.`
* **Integers.** Every integer's magnitude is held to at most 2^19 bits
  (524,288), about 157,826 decimal digits: half the least of the major
  JavaScript engines' bounds on a `bigint` (2^20 bits in SpiderMonkey and in
  JavaScriptCore; about 2^30 in V8), so that the limit stays within each
  engine's as they change. A larger integer is a syntax error, located at its
  literal or FVJ1 state: `` `int` too large: more than 524288 bits. ``, and a
  larger result of an [arithmetic](./flan/operators.md#arithmetic-operators)
  or [bitwise](./flan/operators.md#bitwise-operators) operator is the runtime
  error of the same text, a product, a power, or a left shift which is
  certain to be too large before it is computed (so `2 ** 1000000000` and
  `1 << 1000000000` are that error at once).

### Terminal output

* **The output width.** 50 through 10000 columns, or unlimited: see [the
  output width](./terminal-output.md#the-output-width).
* **Colors.** A palette's <code>xterm<i>N</i></code> index is `0` through `255`,
  and an RGB color has exactly three or six hex digits: see
  [colors](./formats/styled-output.md#colors).

## Limits of this implementation

These are the bounds of the JavaScript implementation, `src/flan-js`,
which the standalone `fvi` binary packages, where the conformance suite pins
none, and the figures of what it does within the limits of the language. The
figures were measured with that binary, on Node 26 (26.13.1, the version the
standalone build holds) on a 16 GiB macOS host, where Node's default heap limit
is about 4 GiB. Node sizes that limit from the host's memory, and the stack
figures depend on the code, so the figures are approximate and hold only for
such a host.

The bound on strings is chosen to be portable, as the language's limit on
integers is: it sits within the bounds of each of the major JavaScript engines
(V8, of Node and Chromium; SpiderMonkey, of Firefox; and JavaScriptCore, of
Safari; see the [references](#references)), so a value within it can be held in
any of the three. The measured figures (time, memory, and stack depth) are
V8's, as above.

`core:implementation`'s [`limits`](./runtime/implementation.md) holds this
implementation's figures too: its bound on strings, which it checks, and as
`fvj1`, its FVJ1 guarantees.

What is guaranteed is that input and output within these bounds are handled.
Past the bound on strings, where the size is known before the work is done, the
value or text is an error of its own, as the entry below states, which ends the
run as an error past a limit of the language does. Otherwise, past a guarantee
on nesting depth, or where the engine reaches a bound of its own first (as the
entries below say), the failure is the engine's: it is reported as an error,
but how that error looks is specific to the implementation, and not part of
what is promised.
The exit status is that of any other error at the same point, or `134` when the
heap is exhausted. Either way, output already written for earlier values stays
written, as for any [error](./fvi/README.md#errors-and-exit-status), and no code
in the vat can catch the failure, which is what keeps the vat from observing
where these bounds fall (see [determinism](./runtime/README.md#determinism)).

### Stated guarantees

This implementation states exactly the FVJ1 floors as its guarantees: see
[implementation guarantees](./formats/fvj1.md#implementation-guarantees). A
program can read them as `core:implementation`'s
[`limits[@fvj1]`](./runtime/implementation.md).
On the host above, each is met with room to spare: a string of 2^24 code
points outside the Basic Multilingual Plane reads from FVJ1 and writes back
as FVJ1 in under a second and about 340 MiB; a byte sequence of 2^24 bytes,
in under a second and about 180 MiB; an array of 2^24 holes, in a fraction of a
second and no more memory than `fvi` starts with (about 65 MiB); an
integer of 2^19 bits reads from an FVAL1 hex literal, writes as FVJ1, and
reads back from FVJ1, each in a fraction of a second; and a value nested 512 levels
deep, the guarantee for depth, reads and writes in FVAL1, FVJ1, and JSON
alike (see [nesting depth](#nesting-depth)). Of the language's guarantees for
Flan programs, each form measured reaches source nesting of 64 levels about
twice over or more, a literal of 512 levels with expressions in it is
evaluated with about three tenths of the stack to spare (see [depth on this
engine](#depth-on-this-engine)), and the shapes tested reach recursion of 256
calls from about 360 to about 1,140 calls deep, by the shape of the function's
body (see [recursion depth](#recursion-depth)).

### Depth on this engine

* **Reading text.** The readers keep the containers they have open in memory,
  not on the engine's call stack, so they take the same small part of the stack
  however deep the text; and since they stop at the limit, text nested far
  deeper fails as quickly.
* **Writing text.** The writers are recursive: writing a value at the limit
  takes up to about a third of the engine's default call stack (FVJ1, for
  records it escapes with `/object`; FVAL1 and JSON, about a tenth), so the
  limit holds when the writer is called with at least that much of the stack
  free, as from a program's top level.
* **Flan programs.** A program's literals are read as text is, so reading one
  takes the same small part of the stack however deep it is, and one with no
  expression in it is then a value. Nesting through what the expression
  grammar reads recurses, and so does evaluating a literal with an expression
  anywhere in it, level by level: one of 512 levels takes about seven tenths of
  the engine's default call stack (arrays, records, and pickles alike), so it
  is evaluated at a program's top level, but not inside much other nesting
  (64 levels of functions, say). Deeper than the 64 levels guaranteed may work
  or may not; past what the engine's call stack holds, the run ends as
  "Everything else", below, states.
* **Chains of calls.** A chain of calls, each made on what the one before it
  produced, is parsed, checked, translated, and evaluated with a loop over its
  calls, not by recursion, so that its length takes none of the engine's
  stack: a method chain (`t.a().b()`), the chain of calls an
  [array](./flan/ast/from-text.md#arrays) or
  [record](./flan/ast/from-text.md#records) literal with an expression in it
  is, and so the arguments of a call whose message is made as it runs. So a
  record literal or a call's keyword arguments of 20,000 entries, each an
  optional one (`k: ?e`) or alternating expressions and literals, takes no
  more of the stack than one of three. Each call of a literal's chain makes its
  value anew from the one before, so evaluating a literal whose value grows
  along its chain takes time in proportion to the square of the chain's
  length: a record literal of 20,000 entries alternating expressions and
  literals is evaluated in about 16 seconds, and an array literal of as many
  elements alternating them, in about 2. A chain of one binary operator
  (`1 + 1 + …`), of `&&` or `||`, or of `else if`s nests as the calls or `if`s
  it is, and its length is bounded as nesting is (see the table below).
* **Comparing values.** The comparison is recursive, since a value's parts are
  compared by their own methods: a comparison at the limit takes up to about a
  third of the engine's default call stack (records; arrays, about a fifth;
  pickles, about a sixth), so the limit holds when the comparison is called
  with at least that much of the stack free, as from a program's top level.
  Without the limit, such a call would reach the end of the stack at about
  1,650 levels of records, 2,500 of arrays, or 2,850 of pickles. The
  intra-type comparisons are recursive in the same way.
* **Hashing values.** Hashing (`.hash()`) handles values of any depth,
  bounded only by memory: it keeps what it has still to visit in memory, not
  on the engine's call stack.
* **Crossing between vats.** A value
  [crosses](./runtime/vats.md#what-crosses) into another vat whatever its
  depth, bounded only by memory, in the same way.
* **Everything else.** Parsing Flan, evaluation, and writing the `debug` form
  are recursive, so the depth they handle is bounded by the engine's call stack
  (for calls of Flan functions, see [recursion on this
  engine](#recursion-on-this-engine)); so is a writer called with less of the
  stack free than it needs. Past the bound, the run ends with an error, the
  problem [`EngineFailure`](./flan/errors.md#enginefailure): in parsing the
  program, or an argument or input of `fvi` which is Flan (`flan-code`); in
  evaluating the program; or in writing its value (a result of `fvi`, or what
  `flan --eval` prints) or its AST (`flan --debug-ast`). With
  `--incremental-writes=on`, a value whose writing ends that way has had its
  text before that point written, and a newline after it.

| Nesting | Deepest that works |
|---------|--------------------|
| A value of nested arrays, written in the `debug` form | about 3,600 levels |
| A Flan program: nested parentheses | about 1,010 levels |
| A Flan program: nested computed values, as in `[([(...)])]` | about 470 levels |
| A Flan program: nested pickle payloads, as in `#T@1(#T@1(...))` | about 500 levels |
| A Flan program: nested method calls, as in `[0]."op []"([0]."op []"(...))` | about 730 levels |
| A Flan program: nested bracket keys, as in `[0][[0][...]]` | about 740 levels |
| A Flan program: nested blocks, as in `{ => { => ... } }` | about 660 levels |
| A Flan program: nested operators, as in `(1 + (1 + ...))` | about 630 levels |
| A Flan program: a chain of one operator, as in `1 + 1 + ...` | about 670 operands |
| A Flan program: a chain of `&&` or `\|\|`, as in `true && true && ...` | about 1,380 operands |
| A Flan program: a chain of `else if`s, as in `if (a) { ... } else if (b) { ... } ...` | about 1,720 `if`s |
| A Flan program: nested `if`s, as in `if (true) { => if (true) { => ... } }` | about 510 levels |
| A Flan program: nested `while`s, as in `while (false) { while (false) { ... } }` | about 190 levels |
| A Flan program: nested `while`s which give values, as in `while (true) { break while (true) { break ... } }` | about 150 levels |
| A Flan program: nested calls of functions which `return`, as in `(fn() { return (fn() { return ... })() })()` | about 190 levels |
| A Flan program: nested optional keyword arguments, as in `(fn(a: ?x) => x)(a: ?(fn(a: ?x) => x)(a: ?...))` | about 140 levels |
| A Flan program: nested record spreads of optional values, as in `{...{a: ?{...{a: ?...}}}}` | about 130 levels |

Text is read only to 512 levels, so the figure for the `debug` form is for a
value built through the library, on the same engine as the binary. The Flan
figures are for the binary; only the 64 levels the language guarantees are
promised.

### Recursion on this engine

A call of a Flan function evaluates the function's body on the engine's call
stack, as evaluation does everything, so how deeply calls can nest is bounded
by that stack. What each call takes depends on how deeply the call it makes is
nested in its body, since each form around the call (a block, an `if`, a
`while`, an operator, a `return`) takes some of the stack too, and so the
shapes in the table under [recursion depth](#recursion-depth) reach different
depths. Those figures are for the binary, called from the program's top level;
only the 256 calls there are promised. Past what the stack holds, the run ends
with the problem
[`EngineFailure`](./flan/errors.md#enginefailure), and status `1`.

A [`while`](./flan/blocks.md#while) takes no stack for its time rounds, so
a computation over more items than recursion reaches is written as a loop,
with [`let`](./flan/declarations.md#let-declarations-and-assignments) variables
to
carry its state from one time round to the next.

### Sizes

* **Memory per value.** A series is read in memory bounded by its longest
  value (see [reading a series of
  values](./fvi/README.md#reading-a-series-of-values-the-default)): values
  read one at a time do not accumulate, and a 100 MB series of small values
  reads in about 140 MiB. A value held in memory takes about the following,
  in bytes, as measured on Node 26.12, each figure counting the 8 bytes by
  which the value's container refers to it:

  * `true`, `false`, or `null` -- 8: each is one shared object.
  * A small `int` -- 72.
  * A `float` -- 64.
  * A `string` or `symbol` of up to 12 characters -- 64, plus a byte per
    character if every character is in Latin-1 (`U+0000` through `U+00FF`), else
    two.
  * An `array` -- 56 when empty; else 104, plus its elements.
  * A `record` -- 48 when empty; else 230 up to four properties, plus its
    values, plus 30 to 70 per property past the fourth.

  So a value of many small parts takes about 100 to 150 bytes per value: an
  array of 35,000 small records (680,001 values in all) takes about 66 MiB.
  A `string` or `symbol` of 13 or more characters read from text is held, on
  this engine, as a part of that text rather than as a copy: it takes 80
  bytes however long it is, and keeps the text it was read from in memory
  for as long as it is held. `fvi` reads its input 64 KiB at a time, so such
  a string keeps up to 64 KiB of the input, and one large value keeps about
  all of its text.
* **One large value.** Reading one large value and writing it back takes,
  at its peak, about 19 times the value's text beyond what `fvi` starts with
  when written compact, and about 20 times when written indented: the array
  of records above, 9.5 MB of compact FVAL1, reads and writes back in about
  250 MiB with `--write-format=compact`, and about 265 MiB indented, as
  measured with the standalone binary on Node 26.13.1, with
  `--incremental-writes=off` (the default when the output is not a terminal). There
  the value's written text is made whole before any of it is written, and is
  held, until it is written, at about a byte per character (two in a stretch
  of text with a character outside Latin-1): about a twentieth of what the run
  takes beyond the start when written compact, and about a fourteenth when
  written indented. The text is put together from pieces, and writing it makes
  it one string first (a value's text is written in a single write; see
  [incremental writing](./fvi/README.md#incremental-writing)), so while it
  is written it is held twice: for a value
  whose text is one long token, such as a `blob` value of 64 MiB written as
  compact FVAL1 (128 MiB of text), that second copy is about a quarter of the
  540 MiB the run takes. The value and the input text it keeps take about half, and most
  of the rest is memory the engine has taken and not yet reclaimed or used.
  A value which a program prints with a
  [data format](./runtime/data-formats.md)'s `write` is held the same way, whole, until it is written, unless the
  call's option `incrementalWrites` is `true`.
  With `--incremental-writes=on`, the text is written as it is made, in batches
  of about 64 Ki characters, and is never held whole: reading and writing
  back the same value then takes about twice its text less than with `off`.
* **A single long token.** A string literal, a run of hex or base64 digits in a
  `blob` or `hash` value or an FVJ1 state, or an `int` literal is read in
  time and memory in proportion to its length: the heap grows by at most a few
  bytes per character of the text while it is read: about 1.3 for a string of
  ASCII characters and for the digits of a `blob` or `hash` value broken up by
  whitespace, 2.3 for an unbroken run of them or an FVJ1 `Bytes@1` state, and up
  to 6 otherwise (for a string dense with escapes, or for an FVJ1 `BigInt@1`
  state, which is converted through hex digits). A 64 MB token of any of these
  kinds reads in at most a few seconds and under 1 GiB. Every token is bounded
  by the engine's strings, and an `int` literal also by the [limit on
  integers](#arrays-and-integers).
  An unterminated multi-line string that runs on through a large input is
  reported as `Unterminated string.` at the end of the input if the input
  ends before the literal passes the bound on strings, and otherwise is a
  syntax error for its length (below), as soon as it passes it.
* **Strings.** The engine's strings hold at most 536,870,888 UTF-16 code
  units, about 537 million, and every string here is held to that bound:
  * A token whose text would be longer is a syntax error, located at the token's
    start: `Token too long: more than 536870888 UTF-16 code units.` For a string
    literal, the text is the literal as written, quotes and escapes included, so
    the longest value of a literal dense with escapes is shorter: 268,435,443
    `\n` escapes read, and one more is that error.
  * The digits of a `blob` or `hash` value, which are taken together, are a
    syntax error past the same length, located at the run of digits that passes
    it: `Payload too long: more than 536870888 digits.`
  * Text read as one string (with `--read-format=string:whole-file`, a line with
    `string:multi`, or a program with `--load-from`) is an error as soon as that
    much has been read: `Text too long: more than 536870888 UTF-16 code units.`
    (for input, a value error; for a program, a usage error).
  * A [template](./flan/templates.md#templates) whose text would be longer, a
    hole whose `minWidth` would pad its text past the bound, an array whose
    elements, [`as String`](../../src/flan-system/skeletons/core/base/Array.flan#coercion-operator-x-as-c),
    would join into a longer string, or a string whose
    [`.map()`](../../src/flan-system/skeletons/core/base/String.flan#map)
    results would, is a runtime error, reported before the string is made
    (for `.map()`, as soon as the results so far would make one longer):
    `Text too long: more than 536870888 UTF-16 code units.`
  * With `--incremental-writes=off` (the default when the output is not a
    terminal), a value whose written text would be longer is a runtime error,
    reported before any of it is written: `Cannot write the value: its text
    would be more than 536870888 UTF-16 code units.` With `on`, the whole
    text is never held,
    and a value's text has no such bound; a single piece of it that is made as
    one string is still held to the bound, and is that error, reported after
    the text before it (see [incremental
    writing](./fvi/README.md#incremental-writing)). A string's
    quoted text is one such piece. Its escapes are made a slice at a time, so
    a string dense with them is written in time and memory in proportion to
    its length: 150 million newlines write as compact FVAL1 in about 3
    seconds and 1.0 GiB, as JSON in about 7 seconds and 1.8 GiB, and as
    indented FVAL1, where the string is a
    [multi-line
    string](../../src/flan-system/skeletons/core/base/String.flan#multi-line-strings)
    of that many lines, in about 6.5 seconds and 750 MiB. A `blob` value is
    written as two hex digits per byte in FVAL1 and as four base64 digits per
    three bytes in FVJ1, so it is that error past about 268 million bytes as
    FVAL1 and about 402 million as FVJ1: one of 150 million bytes writes as
    compact FVAL1 in under a second and 1.2 GiB, and as indented FVAL1 in about
    1.3 seconds and 1.3 GiB, and one of 300 million is that error as FVAL1 and
    writes as FVJ1 in about a second and 1.9 GiB. With `on`, a `blob` value's
    digits are still one piece in compact FVAL1 and in FVJ1, so those bounds
    hold there; in indented FVAL1 they are made a slice of lines at a time, so
    that the one of 300 million bytes writes as indented FVAL1 in about 2.2
    seconds and 1.2 GiB, where with `off` it is that error. Likewise with `on`,
    an array of 270 strings of 2 million characters each writes as compact FVAL1
    (540 million characters) in about 1.4 seconds and 1.2 GiB, where with `off`
    it is that error.

  A string literal of 536,870,886 ASCII characters reads in under a second and
  about 0.7 GiB, and one of 2^27 code points outside the Basic Multilingual
  Plane, in about 3 seconds and 0.7 GiB; a longer one is a syntax error after about 700
  MiB.
* **Arrays.** A run of holes does not cost in proportion to its length, so an
  array of 2^32 - 1 holes, the most an array holds (see [arrays and
  integers](#arrays-and-integers)), reads, writes, and hashes in a fraction of
  a second; what an array costs is in proportion to its elements and its runs
  of holes, though how long a run is still matters, as the figures that follow
  show. A million integers (`0` through `999999`), read and written compact,
  take about half a second and 245 MiB; the same after one run of 2^30 holes,
  about 1.1 seconds and 360 MiB (the engine stores an array with a run that long
  as a dictionary, which takes more time and memory per element); and each after
  a run of three holes, about 1.2 seconds and 335 MiB.
* **Records.** A record holds at most 2^24 (16,777,216) properties, the most
  the engine's `Map` holds. One with more, however it is made (read from text,
  say, or by a program), is past that bound of the engine's: the run ends with
  the problem [`EngineFailure`](./flan/errors.md#enginefailure).
* **Integers.** A hex, binary, or decimal literal or an FVJ1 state too large
  for an `int` (see [arrays and integers](#arrays-and-integers)) is that error
  before it is converted where its count of digits or bytes shows it to be too
  large, as a hex literal of more than 2^17 significant digits does, or a
  decimal literal of more than about 157,826 digits. An integer at the limit
  reads, writes, and reads back in a fraction of a second, in hex or decimal,
  and in no more memory than `fvi` starts with.
* **Hashing.** `.hash(@fid1)` and `.hash(@flan)` each feed a value's byte
  stream to SHA-256 as they walk the value, and take the same time: for a
  value that is data, the two streams differ only by `flan`'s five-byte
  prefix. The time is in proportion to the stream. The bytes of a `blob`
  value hash at about 2.4 GB per second, the speed of SHA-256 itself on the
  host above (one of 64 MiB adds about 30 milliseconds to reading it), and
  `.hash(@sha256)` of a `blob` value takes the same; a long `string` hashes
  at about 1.6 GB per second of its UTF-8 form; a large `int`, at about
  0.5 GB per second of its bytes; and a value of many small parts, at about
  170 MB per second of its compact FVAL1 text. Beyond the value, hashing a
  `blob` value or a value of many small parts takes memory of a fixed size.
  A long `string` is converted to its UTF-8 form whole, and a large `int` to
  its bytes through hex digits, so hashing one takes, while it is hashed,
  about 2 bytes more per character of the string, and about 2.5 more per
  byte of the integer.
* **Heap and engine bounds reached first.** A few paths reach other bounds
  before these. Writing a string with color keeps no data per character
  beyond the string and the output in progress: a string of 128 million
  ASCII characters writes in about 1 second and 0.8 GiB at an unlimited
  [output width](./terminal-output.md#the-output-width) (the default when the
  output is not a terminal), and in about 2 seconds and 0.9 GiB at a width
  of 80; one of 8 million characters outside ASCII, at a width of 80, in
  about 2 seconds and 0.3 GiB. A value printed with a
  [style](./runtime/data-formats.md#the-style-keyword-arguments) costs the
  same.
  And an error message that quotes a token in full cannot be made for a
  token within a few dozen code units of the bound on strings, and ends with
  `RangeError: Invalid string length`.

### The terminal query

* A terminal that answers neither query is waited for up to one second, by
  `queryBackground()`, and by `fvi` and `flan` where the color mode is
  detected: see [asking the terminal](./runtime/terminal.md#asking-the-terminal).

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`3-json-encoding.md`](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md),
  [section
  12](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#12-implementation-guarantees):
  the FVJ1 implementation guarantees and their floors, through the
  [FVJ1](./formats/fvj1.md) page; and
  [`1-fabric-values.md`](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  2.5.1](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax):
  the size limits of a tag. The other limits of the data model and formats are
  this manual's, on the pages each entry links.
* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/) binary64: the
  range of a `float`.
* This manual's pages that define the limits collected here: the [data
  model](./data-model/README.md) and its type pages,
  [FVAL1](./formats/fval1/README.md), [FVJ1](./formats/fvj1.md), [JSON and
  JSONC](./formats/json.md), the [`fvi` CLI tool](./fvi/README.md), and
  [terminal output](./terminal-output.md).
* SpiderMonkey and JavaScriptCore: the bound on a `bigint`, which with V8's
  sets the integer limit. SpiderMonkey's `BigInt::MaxBitLength`, in
  `js/src/vm/BigIntType.h`, and JavaScriptCore's `JSBigInt::maxLengthBits`,
  in `Source/JavaScriptCore/runtime/JSBigInt.h`, are each `1024 * 1024` bits.
  Their bounds on a string are higher than V8's: SpiderMonkey's
  `JS::MaxStringLength`, in `js/public/String.h`, `(1 << 30) - 2` code units,
  and JavaScriptCore's `StringImpl::MaxLength`, in
  `Source/WTF/wtf/text/StringImpl.h`, `2^31 - 1`.
* Node and V8: the engine whose stack, heap, string, and array limits bound
  this implementation, and whose `bigint` limit is the third. Of V8 14.6, the engine of Node 26:
  `String::kMaxLength` in `include/v8-primitive.h`, `(1 << 29) - 24` code
  units on a 64-bit host; and `BigInt::kMaxLengthBits` in
  [`src/objects/bigint.h`](https://github.com/v8/v8/blob/14.6.202.34/src/objects/bigint.h),
  `1 << 30`. Of V8's later
  [`src/objects/bigint.h`](https://github.com/v8/v8/blob/306320cb693aa7994922877db1296077606009c8/src/objects/bigint.h),
  `BigInt::kMaxBits`, `((1 << 30) - 1) / 64 * 64` bits on a 64-bit host.
* [ECMA-262](https://tc39.es/ecma262/#sec-array-exotic-objects) section
  10.4.2, Array Exotic Objects: `ArrayCreate()`'s bound of 2^32 - 1 on an
  array's length.
