JSON and JSONC
==============

JSON (RFC 8259) is the interchange format nearly every system reads and writes,
and JSONC is JSON with comments. `fvi` reads either with `--read-format=json` or
`--read-format=jsonc`, and writes either with `--write-format=json` or
`--write-format=jsonc`, which write the same text (except for the prefix
`jsonc:prefixed` adds); the library has the same operations. This page specifies
the two grammars, how JSON values map onto `FabricValue`s in both directions,
and what is an error.

The guiding rule is the [project motto](../flan/README.md#the-motto), **"Death
before confusion!"**: a value is read or written as exactly what it is, or not
at all. JSON has no form for most `FabricValue` types, and none is invented for
them. In particular JSON has one kind of number, and it is the
[`float`](../../src/flan-system/skeletons/core/base/Float.flan): every JSON
number reads as a float, and an
[`int`](../../src/flan-system/skeletons/core/base/Int.flan) cannot be written as
JSON at all, because `1` on the way out would come back as `1.0`, a different
value.

## The grammars

**JSON** is exactly RFC 8259: the values `null`, `true`, and `false`; numbers
with no leading zero, no `+`, no hex, and no `NaN` or `Infinity`; strings in
double quotes, with the escapes `\"`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`,
`\t`, and `\uXXXX`, and no unescaped control character (below U+0020);
arrays; and objects whose keys are strings. Whitespace is space, tab,
newline, and carriage return. There is nothing else: no trailing comma, no
single quotes, no comments.

**JSONC** is JSON plus comments: `//` through the end of its line, or
`/* ... */`, allowed wherever JSON whitespace is allowed, and nowhere else (a
comment marker inside a string is text). That is the whole difference; the
trailing commas and other extensions some JSONC readers accept are not part
of it, and a block comment that never ends is a syntax error. There is no
standard for JSONC; this is the common meaning, as in Microsoft's
`jsonc-parser` and the files Visual Studio Code reads with it, and as the
community draft at [jsonc.org](https://jsonc.org/) describes it.

A text in either grammar is carried as UTF-8 under the same
[text encoding](./fval1/README.md#text-encoding) rules as FVAL1. A
series of values is one text after another, with whitespace (and comments,
in JSONC) between.

## Reading

A JSON value becomes a `FabricValue` by this mapping, and there is no other:

* `null`: `null`.
* `true`, `false`: `boolean`.
* A number: `float`, always. `1` reads as the float `1.0`, as do `1.0` and
  `1e0`. `-0` is the float negative zero. A number too large in magnitude for an
  IEEE 754 double (`1e400`) is a syntax error; one too small (`1e-400`) rounds
  to zero as a double does.
* A string: `string`. A `\uXXXX` escape is one UTF-16 code unit, so an escape of
  a lead surrogate and one of a trail surrogate right after it are the one
  character which the pair encodes. Any other surrogate is the [unpaired
  surrogate](../../src/flan-system/skeletons/core/base/String.flan) that FVAL
  writes as `\u{...}`.
* An array: `array`, with no holes (JSON has none).
* An object: `record`, with the keys as written. An object naming one key twice
  is a syntax error. A record's keys are symbols, at most 1024 code points
  each (see
  [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan#overview-and-semantics)),
  so a longer key is a syntax error too, though JSON itself sets no such limit
  and other implementations accept such text.

Nothing is read as an `int`, `undefined`, `char`, `symbol`, `blob`, `hash`,
`quant`, `pickle`, `message`, or a hole, since JSON has no form for any of them.
(The [FVJ1](./fvj1.md) encoding is JSON with forms for all of them but `char`,
for a `quant` only those of the standard units, and is its own read format.)

```console
$ fvi --read-format=json <<<'{"a": [1, 2.5, "xé"], "b": null}'
{
  a: [
    1.0,
    2.5,
    "xé"
  ],
  b: null
}

$ fvi --read-format=jsonc --write-format=compact <<<'[1, /* two */ 2] // done'
[1.0,2.0]
```

A syntax error is reported like any other, with its line and column; the
messages are listed with the
[JSON syntax errors](../flan/errors.md#json-syntax-errors).

## Writing

A value is written as JSON by this mapping, and a value with no entry here is
a [runtime error](../flan/errors.md#json-encoding-errors), never converted:

* `null`: `null`.
* `boolean`: `true`, `false`.
* `float`, finite: a JSON number, in the same shortest round-trip digits as
  [FVAL](../../src/flan-system/skeletons/core/base/Float.flan) writes,
  without that syntax's trailing dot: `42`, `0.1`, `1e+21`, `5e-324`; negative
  zero as `-0`.
* `float`, NaN or an infinity: a runtime error; JSON has no number for them.
* `string`: a JSON string; see below for the escaping. One with a [split
  surrogate
  pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs)
  is a runtime error, since its two halves would read back as the pair. So is a
  record key with one.
* `array`, with no holes: a JSON array.
* `array`, with a hole: a runtime error.
* `record`: a JSON object, keys in the record's order (code point order).
* `int`: a runtime error: JSON has no integers, only floats, and `1` would read
  back as `1.0`.
* `undefined`, `char`, `symbol`, `blob`, `hash`, `quant`, `pickle`, and
  `message`: a runtime error.

In a JSON string, `"` and `\` are escaped as `\"` and `\\`; the control
characters U+0000 through U+001F as `\b`, `\f`, `\n`, `\r`, and `\t` where
JSON has those escapes and as `\u00xx` (lowercase hex) otherwise; an unpaired
surrogate as `\uxxxx` (lowercase hex); and every other character, including
`/`, DEL, and U+2028, as itself. This is the same escaping FVJ1 writes.

The text is, by default, an indented form in the vein of FVAL1's [simple
indented form](./fval1/README.md#output-forms): two-space indentation
(or the <code>indent=<i>n</i></code> variant's number of spaces), one
element or member per line, an opening bracket on the line that introduces it, a
closing bracket on a line of its own, an empty array or object as `[]` or `{}`,
and a member as `"key": value`. The `compact` variant
(`--write-format=json:compact` or `jsonc:compact`) writes the same JSON with no
whitespace at all, one value per line. `--write-format=json` and
`--write-format=jsonc` write exactly the same text, since a writer has no
comments to write, with one exception: the `prefixed` variant, which only
`jsonc` takes, writes the **JSONC prefix**, the comment `// -*- jsonc -*-`, on
a line of its own before each value, as `fval1:prefixed` writes `fval1:`
before each (so not at all when there is no value to write). A `jsonc` reader
takes each such line as the comment it is, so `jsonc:prefixed` output, a
series of values included, round-trips through `--read-format=jsonc`; for a
`json` reader it is a syntax error.

```console
$ fvi --write-format=json <<<'{ a: 1.0, b: "é\n", c: [true, null], d: {} }'
{
  "a": 1,
  "b": "é\n",
  "c": [
    true,
    null
  ],
  "d": {}
}

$ fvi --write-format=json <<<'{ a: 1 }'
(stdin): Cannot write a value of class `Int` as JSON.
```

Everything JSON can carry round-trips: a value written as JSON and read back
is equal to the original, and a JSON text read and written back is the same
JSON value (in this form's layout). A float written as JSON and read back
is the same float, so `1.0` survives, but it arrives as `1`, which FVAL would
read as an `int`: the trailing dot is FVAL1's distinction, and JSON
has no way to carry it.

## References

* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259): JSON, the grammar
  `json` reads exactly and both formats write.
* [ECMA-404, 2nd edition](https://ecma-international.org/publications-and-standards/standards/ecma-404/):
  the JSON syntax, as the same grammar.
* Microsoft's [`jsonc-parser`](https://github.com/microsoft/node-jsonc-parser)
  and Visual Studio Code's settings files: the common meaning of JSONC that
  `jsonc` follows, JSON with `//` and `/* */` comments. (Cited for the
  meaning only; nothing of theirs is used.)
* [jsonc.org](https://jsonc.org/): a community draft specification of JSONC,
  not a standards-body document. It credits Microsoft with the format and
  leaves trailing commas optional; `jsonc` does not accept them. Its
  "Filename Extension" section gives `// -*- jsonc -*-`, the JSONC prefix, as
  a mode line marking a file as JSONC.
* The GNU Emacs manual, [Choosing File
  Modes](https://www.gnu.org/software/emacs/manual/html_node/emacs/Choosing-Modes.html):
  the `-*-` mode line the JSONC prefix is in the form of.
* ECMA-262 [`Number::toString(x, 10)`
  ](https://tc39.es/ecma262/#sec-numeric-types-number-tostring): the digits
  of a number.
* ECMA-262 [`QuoteJSONString`](https://tc39.es/ecma262/#sec-quotejsonstring):
  the escaping of a string, which is that of `JSON.stringify()`.
* IEEE 754 binary64: the values of JSON numbers.
