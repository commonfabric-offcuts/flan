FVJ1
====

FVJ1 ("Fabric Value JSON, version 1") is the JSON-based wire format of the
Fabric data model: the text `fvj1:` followed by JSON, in which the types JSON
cannot carry directly appear as single-key objects whose key is a type tag with
a `/` in front, such as `{"/Bytes@1":"AQID"}`. The wire format itself is
specified by the Common Fabric [`labs`](https://github.com/commonfabric/labs)
project, in
[`3-json-encoding.md`](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md);
that document is the authority on what the text means. This page specifies how
`FabricValue`s map onto it in both directions, which texts an implementation
writes, and which are errors.

`fvi` reads FVJ1 with `--read-format=fvj1` and writes it with
`--write-format=fvj1`; the library has the same two operations.

## Reading

An FVJ1 text is the prefix `fvj1:` and then one JSON value, carried as UTF-8
under the same [text encoding](./fval1/README.md#text-encoding) rules as FVAL1.
JSON whitespace (space, tab, newline, carriage return) may appear before the
prefix, between the prefix and the JSON, inside the JSON wherever JSON allows
it, and after. A series of values is simply one such text after another. Reading
follows the wire format exactly, with these syntax errors, as the format calls
for: a number written as `-0`, a number too large for an IEEE 754 double, an
object naming one key twice, and every reserved-form violation listed below.

The JSON value becomes a `FabricValue` by this mapping:

* `null`, `true`, `false`: `null`, `boolean`.
* A number: `float`. JSON has one kind of number, and it is this one; `fvj1:42`
  reads as the float `42.0`.
* A string: `string`.
* An array: `array`. An element <code>{"/hole":<i>n</i>}</code> stands for _n_
  holes, _n_ a positive integer written in digits alone: a count is checked as
  written, so zero, a negative count, and a count with a fraction or an exponent
  (`2.0`, `2e0`) are syntax errors. Adjacent runs merge.
* An object with no key beginning with `/`: `record`, with the keys as written.
* <code>{"/object":<i>object</i>}</code>: `record`, with the inner object's keys
  taken literally (even ones beginning with `/`) and its values read normally.
* <code>{"/quote":<i>value</i>}</code>: The value read literally: objects become
  records with their keys as written, arrays become arrays, and nothing is a
  tagged form or a hole marker.
* <code>{"/<i>Tag</i>":<i>state</i>}</code>, _Tag_ a standard type: The
  corresponding value, from its state; see the list after this one.
* <code>{"/<i>Tag</i>":<i>state</i>}</code>, any other type tag: `pickle` with
  that tag and the state, read normally, as its payload.

The key of a tagged form is a [type tag](../flan/values.md#tags)
with `/` in front, in the syntax every interchange format shares: zero or more
prefixes, each followed by `.`, then a name, and then `@` and a version, with
nothing before or after. Each prefix and the name is an
[identifier](../flan/values.md#identifiers), an ASCII letter or `_`
followed by ASCII letters, digits, and `_`, in any case, and a version is a
decimal integer of at least 1 with no leading zero; a type tag always has a
version. So `Bytes@1`, `bytes@1`, `Abc123@1234`, `core.Thing@1`, `Sys.Boop@1`,
`sys.beep.Boop@1`, `sys_x.Boop@1`, `_@1`, and `quote@1` are type tags. Neither a
type tag's prefixes nor its case carry meaning of their own: a type tag which is
not a standard type reads as a `pickle` like any other. The escapes `/object`
and `/quote` and the hole marker `/hole` are the format's own forms rather than
types, and their names, having no version, are not type tags; each is read as
its form, never as a pickle. Any other key beginning with `/` is a reserved-form
violation, a syntax error: a bare `/`, a key whose remainder is not a type tag
(`/widget`, `/Bytes`, and `/fid1`, which have no version; `/sys.Boop`, which has
a prefix and no version; `/Bytes@0`, `/Bytes@01`, `/ Bytes@1`, `/By-tes@1`, and
`/sys$x.Boop@1`; and `/sys..Boop@1` and `/.Boop@1`, which have an empty prefix),
a reserved key in an object that has other keys (`{"/object":{"a":1},"b":2}`,
`{"/quote":1,"a":1}`), `/hole` anywhere but directly inside an array or with a
count that is not a positive integer, and `/object` over anything but an object.

The two escapes can be nested, and each has its own meaning wherever it appears:
inside `/object` the inner object's keys are literal but its values are read
normally, so a value `{"/quote":...}` there is a quote, and `{"/Bytes@1":...}`
there is a `blob`; inside `/quote` nothing is a form, so `{"/object":{...}}`
there is a record with the key `/object`, and `{"/Bytes@1":"AQ"}` there is a
record with the key `/Bytes@1` and the string `"AQ"`. `{"/object":{}}` and
`{"/quote":{}}` are both the empty record. The same rules apply inside the
payload of a pickle, which is read normally: `{"/Link@1":{"/x.y":1}}` is a
syntax error, since `/x.y` is not a type tag, while
`{"/Link@1":{"/object":{"/x.y":1}}}` is a pickle whose payload has the key
`/x.y`.

These are the standard types and their states, exactly as the wire format
defines them. (It reserves `Message@1` for a message.) Eleven of them stand for
a type of this data model: four of those are the forms of a
[`quant`](../../src/flan-system/skeletons/core/base/Quant.flan) under the
[standard quant
units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics).
The other two are the [standard pickle
tags](../flan/standard-pickle-tags.md), which read as a pickle under the
tag, its payload made from the state:

* `Undefined@1`: The state is `null`, and nothing else. Read as `undefined`.
* `Symbol@1`: The state is a string of at most 1024 code points (the format's
  limit, and the data model's). Read as `symbol`. A longer state is a syntax
  error, as any other bad state is: ``Bad state for `Symbol@1`: a symbol's
  string is at most 1024 code points.``
* `SpecialNumber@1`: The state is one of `"-0"`, `"NaN"`, `"+Infinity"`,
  `"-Infinity"`. Read as `float`.
* `BigInt@1`: The state is base64url of the minimal two's-complement big-endian
  bytes. Read as `int`.
* `Bytes@1`: The state is base64url, possibly empty. Read as `blob`.
* `Hash@1`: The state is
  <code>{"tag":<i>string</i>,"hash":<i>base64url</i>}</code>, the tag in the
  [tag syntax](../flan/values.md#tags) and the hash possibly empty.
  Read as `hash`.
* `Message@1`: The state is
  <code>{"args":<i>array</i>,"keywords":<i>object</i>,"name":<i>string</i>}</code>,
  exactly those three properties: `args` and `keywords` read normally, as an
  `array` with no holes and a `record` (an object which reads as a value of
  another type, a tagged form, is a syntax error), and `name` a string of at
  most 1024 code points, as a `Symbol@1` state is. Read as
  [`message`](../../src/flan-system/skeletons/core/base/Message.flan), of
  that name, positional arguments, and keyword arguments. The wire format
  reserves this type and its state for a message ([section
  3](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#3-standard-type-encodings)).
  An implementation without messages reads it as a value of a type it does not
  know, which is an instance, with an instance's hash and depth rather than a
  message's.
* `EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, `DurationDay@1`: The state is
  as `BigInt@1`. Read as `quant` of the unit `epochNsec`, `epochDay`,
  `durationNsec`, or `durationDay` respectively, with the `int` as its value.
* `KeyPair@1`: The state is <code>{"algorithm":<i>non-empty
  string</i>,"publicKey":{"/Bytes@1":<i>base64url</i>},"privateKey":{"/Bytes@1":<i>base64url</i>}}</code>.
  Read as `pickle` under the tag, with the state, read as any pickle's, as
  its payload: a record of `algorithm` as a `string` and `publicKey` and
  `privateKey` as `blob`s.
* `Unavailable@1`: The state is <code>{"reason":<i>string</i>}</code>, with
  `"errorKind"` exactly when the reason is `"error"` and `"message"` only then
  and optionally, each a string; the vocabularies are those of the [standard
  pickle tag](../flan/standard-pickle-tags.md#unavailable1). Read as
  `pickle` under the tag, with the state, read as any pickle's, as its payload:
  a record of `string`s.

Neither the state of a standard type nor the value which is read from it, a
`quant` included, is a level of [nesting](../limits.md#nesting-depth). The
exception is a message: a `Message@1` is a level, and its `args` and `keywords`
are levels within it, as a message and its arguments are in FVAL1 and as the
wire format counts them ([section
12](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#12-implementation-guarantees)).
The state of a `KeyPair@1` or `Unavailable@1` is read as any pickle's payload
is, so that the pickle and its record are two levels, in FVJ1 as in FVAL1, and
each key of a key pair, a `Bytes@1`, is not a level.

A state of the wrong shape (a string where an object is required, a number where
a string is), with a missing or extra property, or with a value outside its
vocabulary is a syntax error. So a `KeyPair@1` whose keys are strings rather
than `Bytes@1` values, an `Unavailable@1` whose `message` is `null`, or which
pairs a message with a reason other than `"error"`, is a syntax error, and so
is a `SpecialNumber@1` whose state is a number. The state of a `KeyPair@1` or
`Unavailable@1` is checked once it is read as a payload, and a problem is
reported in the state's own terms (see [FVJ1 syntax
errors](../flan/errors.md#fvj1-syntax-errors)).

A base64url state is RFC 4648 section 5 text, with these rules, in which the
characters are counted in code points, as a string's length is:

* Padding is accepted exactly as RFC 4648 sections 3.2 and 4 write it: `=` only
  at the end, and exactly as many as complete the final group of characters to
  four.
  `AQ==` and `AQI=` are accepted (and read the same as `AQ` and `AQI`); `AA=`,
  `AAA==`, `AAAA=`, and `==` are syntax errors.
* The number of characters before any padding is never one more than a multiple
  of four.
* The standard base64 characters `+` and `/` are syntax errors, as is any other
  character outside the alphabet, whitespace included (`AQ I`).
* The bits the characters carry past the last whole byte must be zero, as RFC
  4648 section 3.5 lets a decoder require: `AQ` is the one spelling of the byte
  `0x01`, and `AR` is a syntax error.

A state which breaks several of these rules is reported for the first of them,
in the order above: `A=` for its padding, `A+AAA` for its length, and `A+` for
its `+`. A character outside the Basic Multilingual Plane is one character, so
`AAA😀` is reported for its `😀`, and `AAAA😀` for its length.

An integer state (`BigInt@1`, and the values of `EpochNsec@1`, `EpochDay@1`,
`DurationNsec@1`, and `DurationDay@1`) is the base64url of
the value's minimal two's-complement big-endian bytes: at least one byte, and
with no leading `0x00` or `0xff` byte the sign does not need. `AAA` (`00 00`),
`AH8` (`00 7f`), `__8` (`ff ff`), and `_4A` (`ff 80`) are syntax errors; `AA`,
`fw`, `_w`, and `gA` are the spellings of `0`, `127`, `-1`, and `-128`.

The Fabric data model's own pickle types, `Link@1`, `Map@1`, `Set@1`,
`Error@1`, and `Problematic@1`, are not standard types here: they read as
pickles with those tags, like any other tag, with the state read normally
as the payload, and write back the same way. The rules the wire format sets
on those types' states (such as the required `type` and `message` of an
`Error@1`, its `name` that is `null` or absent for a name the same as the
type, or the object a `Link@1` payload must be) are not applied: an
`Error@1` with no `message` reads as a pickle whose payload lacks that
key, and writes back without it.

## Implementation guarantees

[Section
12](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#12-implementation-guarantees)
of the wire-format specification has an implementation state how large a value
it guarantees to encode and decode, by eight measures, each with a floor. The
JavaScript and the Rust implementation both guarantee exactly the floors:

| Measure | Guarantee |
|---------|-----------|
| Length of an array, holes counted | 2^24 (16,777,216) elements |
| Members of a record, including a type's state | 2^14 (16,384) members |
| Length of a string, in code points | 2^24 (16,777,216) |
| Length of a byte sequence | 2^24 (16,777,216) bytes |
| Length of a symbol's key, in code points | 2^10 (1,024) |
| Length of a record's key, in code points | 2^10 (1,024) |
| Depth, in containers | 2^9 (512) |
| Size of an integer's minimal two's-complement state, in bytes | 2^16 (65,536) bytes (2^19 bits) |

A program can read these figures as values: `core:implementation`'s
[`limits[@fvj1]`](../../src/flan-system/skeletons/core/implementation.flan)
holds each, by the names `arrayLength`, `recordProperties`, `stringLength`,
`blobLength`, `symbolLength` (for both kinds of key), `nestingDepth`, and
`intBits` (in bits), in the order of the table.

Past a guarantee, the implementation may still handle the value, and the manual
promises nothing either way, with two exceptions. One is depth: a value nested
deeper is a syntax error when it is read, and a runtime error when it is written
(see [nesting depth](../limits.md#nesting-depth)). The other is the length of a
key, a symbol's or a record's. That figure is the format's limit as well as its
floor, so a longer key is an error in every implementation. A record's keys are
symbols here, so the one limit of a
[symbol](../../src/flan-system/skeletons/core/base/Symbol.flan#overview-and-semantics)
holds for both.

A `labs` fixture entry whose `requires` names a figure past one of these does
not apply to either implementation, and the conformance tooling skips it.

## Writing

An implementation writes exactly one text for a given value, the canonical text
that [section
11](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#11-canonical-text)
of the wire-format specification defines: `fvj1:` and then JSON with no
whitespace, by this mapping. The choice between `/quote` and `/object` for a
record with a key beginning with `/` is the one [section
6](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#6-escaping)
of that specification requires, not a preference.

* `null`, `boolean`: `null`, `true`, `false`.
* `string`: a JSON string; see below for the escaping, and for the strings which
  have none.
* `float`, finite and not negative zero: a JSON number, in the same shortest
  round-trip digits as
  [FVAL](../../src/flan-system/skeletons/core/base/Float.flan) writes,
  without that syntax's trailing dot: `42`, `0.1`, `1e+21`, `5e-324`.
* `float`, otherwise: `{"/SpecialNumber@1":"-0"}`, `"NaN"`, `"+Infinity"`, or
  `"-Infinity"`.
* `int`: <code>{"/BigInt@1":<i>base64url</i>}</code>, unpadded.
* `undefined`: `{"/Undefined@1":null}`.
* `symbol`: <code>{"/Symbol@1":<i>string</i>}</code>.
* `blob`: <code>{"/Bytes@1":<i>base64url</i>}</code>.
* `hash`:
  <code>{"/Hash@1":{"hash":<i>base64url</i>,"tag":<i>string</i>}}</code>.
* `array`: a JSON array, each run of holes as one
  <code>{"/hole":<i>n</i>}</code>.
* `record`, no key beginning with `/`: a JSON object.
* `record`, some key beginning with `/`, and every value in it (recursively) a
  `null`, boolean, string, finite non-negative-zero float, record, or hole-free
  array: <code>{"/quote":<i>the record as plain JSON</i>}</code>.
* `record`, some key beginning with `/`, otherwise: `{"/object":<the record as a
  JSON object, values written normally>}`.
* `quant` of unit `epochNsec`, `epochDay`, `durationNsec`, or `durationDay`,
  with an `int` value: <code>{"/EpochNsec@1":<i>base64url</i>}</code> and so on,
  the unit's tag and the `int` value's integer state, unpadded.
* `message`:
  <code>{"/Message@1":{"args":<i>array</i>,"keywords":<i>record</i>,"name":<i>string</i>}}</code>,
  the arguments written as any array and record are.
* `pickle` under `KeyPair@1` or `Unavailable@1`:
  <code>{"/<i>tag</i>":<i>payload</i>}</code>, as for any other pickle, so that
  each `blob` is a `Bytes@1`.
* any other `pickle`: <code>{"/<i>tag</i>":<i>payload</i>}</code>.

Object keys are written in code point order, which is UTF-8 byte order. In a
JSON string, `"` and `\` are escaped as `\"` and `\\`; the control characters
U+0000 through U+001F as `\b`, `\f`, `\n`, `\r`, and `\t` where JSON has
those escapes and as `\u00xx` (lowercase hex) otherwise; an unpaired surrogate
as `\uxxxx` (lowercase hex); and every other character, including `/`, DEL, and
U+2028, as itself.

A string with a [split surrogate
pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs)
cannot be written, whether it is a value or a name (a symbol, a record key, a
message's name, or a keyword): its two halves would read back as the pair.
Writing one, or a value containing one, is a [runtime
error](../flan/errors.md#fvj1-encoding-errors).

A pickle can be written only if its tag is a type tag by the rule above and is
not one of the eleven standard types in the second list that stand for another
type, a hash only if its algorithm tag is in the tag syntax, and a `quant` only
if its unit is one of the [standard quant
units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics)
and its value is an `int`. A pickle under a standard pickle tag can be written
only if its payload is one the [tag takes](../flan/standard-pickle-tags.md).
Writing any other pickle, hash, or `quant` (or a value containing one) is a
[runtime error](../flan/errors.md#fvj1-encoding-errors), and so is writing any
[`char`](../../src/flan-system/skeletons/core/base/Char.flan), which the wire
format has no type for. So `#EpochDay@1(7)`, a pickle, is an error to write,
since FVJ1's `EpochDay@1` is the form of `#quant(epochDay: 7)`, and FVJ1 never
reads a pickle under that tag. Apart from those cases, FVJ1 can write any pickle
which FVAL1 can, if it can write the payload: `#com.example.Widget@2(1.0)` is
written as `fvj1:{"/com.example.Widget@2":1}`, and `#quote@1(1.0)` as
`fvj1:{"/quote@1":1}`, a type tag rather than the escape. A tag outside the rule
is an error: one with no version, such as `widget`, the special forms' names,
and `com.example.Draft`, and one which only the quoted syntax can write. The
same goes for a hash: FVJ1 writes one exactly when FVAL1 can.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`3-json-encoding.md`](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md):
  the FVJ1 wire format, the authority this page maps onto `FabricValue`s, and in
  particular its [section
  3](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#3-standard-type-encodings),
  the standard types' states, `Message@1`'s among them; [section
  12](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#12-implementation-guarantees),
  the depth of a value, a message's included; and sections
  [2](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#2-key-convention-typeversion)
  and
  [9](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#9--key-reservation-rule),
  the key convention and the reservation of keys beginning with `/`; and
  sections
  [2.5.1](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax)
  through
  [2.5.3](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#253-interchange-and-implementation-latitude)
  of
  [`1-fabric-values.md`](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  the tag and type tag syntaxes the format shares with every other interchange
  format, and [section
  1.4.9](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#149-fabrichash)
  there, the tag syntax of a `Hash@1` state's algorithm tag.
* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html): JSON, the layer under
  this format; the [JSON page](./json.md) specifies that layer on its own.
* ECMA-262 [`Number::toString(x, 10)`
  ](https://tc39.es/ecma262/#sec-numeric-types-number-tostring): the digits
  of a number, the same as the JSON page's.
* ECMA-262 [`QuoteJSONString`](https://tc39.es/ecma262/#sec-quotejsonstring):
  the escaping of a string, which [section
  11.3](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#113-strings)
  of the wire-format specification requires, the same as the JSON page's.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html) section 5: base64url;
  sections 3.2 and 4, its padding; and section 3.5, the zero bits past the
  last whole byte.
* IEEE 754 binary64: the values of JSON numbers and `SpecialNumber@1`.
