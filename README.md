`fabrival` and `fvi`: Fabric Value tools
========================================

The Fabric Value tools implement reading, writing, access, and modification of
`FabricValue` data. It is delivered both as a library called `fabrival` and a
CLI tool called `fvi` ("Fabric Value Inspector"). `fvi` is notionally like `jq`
but for `FabricValue`, though the modification syntax is not particularly
related.

The reference implementation is pure JavaScript (ECMAScript 2026). It also has
an implementation in Rust. It can be built as both a standalone CLI and in
library form for POSIX, WASM, and browser environments. (See the `README.md`
files in the `src` subdirectories for more detail.)

## Quick guide (examples)

### Parse and rewrite

#### Simple indented form

Defaults to "simple indented form" with two-space indents. Also works with
`--format=simple-indented`.

Defaults to reading a series of values from stdin (`--read=value-stream`).
Values in the series need no delimiting between them beyond whatever is
required for the syntax to be unambiguous (e.g., two adjacent numbers need
whitespace between them, but `[1][2]` is two values). Zero values is fine (no
output, success). Processing stops at the first value that cannot be parsed or
(if an expression is given) evaluated, with an error after any output already
produced for the values before it. Values can be instead taken from the
commandline via the `--value=<value>` option, which may be specified more than
once, with values fed to the system in the order given. The option
`--read=one-value` indicates that the input on stdin is expected to be exactly
one value (zero or more than one are both errors). `--read` and `--value` are
mutually exclusive.

```
$ fvi <<<'undefined'
undefined

$ fvi --format=simple-indented <<<$'true\nfalse'
true
false

$ fvi --read=one-value <<<'@florp'
@florp

$ fvi --value='123'
123

$ fvi --value='"blorp"' --value='"bloop"'
"blorp"
"bloop"

$ fvi <<<'(:0x 1234 5678:)'
(: 0x
  12345678
:)

$ fvi <<<$'
  (# goodHash7: AAECAwQFBgcI #)
  (# "abc def": (: 0x000102030405060708 :) #)'
(# goodHash7: AAECAwQFBgcI #)
(# "abc def": AAECAwQFBgcI #)

$ fvi <<<'["x", "y"]'
[
  "x",
  "y"
]

$ fvi <<<'{ a: 914, b: 226 }'
{
  a: 914,
  b: 226
}

$ fvi <<<'(: Donut@2: { filled: false, coated: true } :)'
(:
  Donut@2: {
    coated: true,
    filled: false
  }
:)
```

#### Compact single-line form.
`--format=compact` for "compact single-line" form.

```
$ fvi --format=compact <<<$'[ 10, 20 ]\n[30]'
[10,20]
[30]

$ fvi --format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}

$ fvi --format=compact <<<'(: Zoop: @boop :)'
(:Zoop:@boop:)
```

#### Access

A single (non-option) command-line argument is an expression to evaluate.
`value` denotes the value that was read. Passing no argument (as above) is the
same as just passing `value`.

(The syntax here is intentionally minimal, as of this writing.)

```
$ fvi 'value' <<<'"stuff"'
"stuff"

$ fvi 'value[2]' <<<'["a", "b", "c", "d"]'
"c"

$ fvi 'value.length' <<<'["a", "b", "c", "d"]'
4

$ fvi 'value["x"]' <<<'{ x: 10.2, y: 56.7 }'
10.2

$ fvi 'value[1]["x"][2]' <<<'[null, { x: [0, 10, 20] }]'
20

$ fvi 'value.tag' <<<'(: Donut@2: { filled: false, coated: true } :)'
"Donut@2"

$ fvi 'value.payload["filled"]' <<<'(: Donut@2: { filled: false, coated: true } :)'
false
```

### Formats

"Compact single-line" form is always output as a single line, and omits all
spaces other than those in quoted strings.

"Simple indented" form represents unstructured values (and "barely structured
values", i.e. symbols) the same as compact form. Structured values are
represented with the opening indicator ending the line it started on, followed
by each element starting a new line, and finally the closing indicator on its
own line. Each layer of structure nesting increases the indentation by the
defined indentation amount (which is fixed at two spaces, as of this writing).

### Whitespace, comments, and punctuation

* Whitespace is allowed between any two tokens. The recognized whitespace
  characters are space, newline (`\n`), carriage return (`\r`), and tab
  (`\t`).
* Comments are allowed wherever whitespace is, and are treated as whitespace.
  Two forms are recognized: `// ...` through the end of the line, and
  `/* ... */`, which ends at the first `*/` (that is, block comments do not
  nest). An unterminated `/*` is a syntax error. Comments never appear in
  output.
* Trailing commas (e.g. `[1, 2,]`) are a syntax error.
* Unnecessary leading zeros on decimal-form numbers (e.g. `007` or `00.5`) are
  a syntax error. (This avoids any confusion with octal notation.) Leading
  zeros after a `0x` or `0b` prefix are fine (e.g. `0x00ff`).

### Types

`FabricValue` is a data type that encompasses:

* types and syntax for everything representable in JSON.
* a set of additional types to cover further territory available in JavaScript.
* a general "instance" type which is meant to be a catch-all for type-tagged
  data (which isn't mistaken for any other type).
* TODO: eventually, other sensible basic types.

* array: `[ 1, "x", null ]`
  * Square bracket-surrounded.
  * Comma-separated values.
  * Values must be specified.
  * `.length` to get the length, which includes sparse array holes.
  * `.size` to get the count of elements, which _does not_ include sparse array
    holes.
  * Square bracket syntax to retrieve values by index.
  * Array holes are indicated by `void` instead of a value. Runs of array holes
    can be indicated by `void * <N>` where `<N>` is a positive integer, in any
    of the accepted integer syntaxes (so, for example, `0x10` and `1_000` are
    fine). `void * 0` and negative counts are syntax errors.
  * When converting to a string:
    * Empty array always represented as `[]` no matter the conversion format.
    * Holes are represented as `void` for a single hole and `void * <N>` for
      a run of two or more, with `<N>` in plain decimal. In compact mode, no
      internal spaces: `void*<N>`.

* boolean: `true`
  * Just `true` or `false`.

* bytes (a/k/a byte array, byte buffer, or byte string): 
  `(: 0x 01ab9927 5678 :)`
  * Sequence of zero or more two-hex-digit bytes, in order. Lower and upper case
    are both accepted.
  * Spaces allowed at byte boundaries (for clarity, not significant for
    parsing).
  * When converted to a string:
    * In compact mode, no internal spaces.
    * In simple indented mode:
      * `(: 0x` on its own line.
      * Up to 16 bytes per content line, with a space every four bytes.
      * `:)` on its own line.
  * `.length` or `.size` to get the length in bytes.
  * Square bracket syntax to retrieve individual bytes (as integers in the range
    0..255) by index.
  * When converting to a string:
    * Empty byte array always represented as `(:0x:)` no matter the conversion
      format.
    * Alpha hex values are always lower case.

* float: `3.14159`
  * IEEE754 64-bit.
  * Decimal representation only. (No `0x` or `0b` prefixes.)
  * The dot may be at the start or end of the number (`.5` and `5.` are both
    accepted).
  * `eNNN`, `e+NNN`, or `e-NNN` for exponents. `e` and `E` are both accepted.
  * `-` prefix for negative numbers.
  * Optional `+` prefix for positive numbers.
  * Special non-finite values: `infinity`, `+infinity`, `-infinity`, `nan`.
  * Negative zero (e.g. `-0.0`) is considered distinct from regular zero.
  * Must include either a dot or an `e`, or be one of the special non-finite
    values. (Otherwise it's either an integer or a syntax error.)
  * Accepts `_` in the middle of numbers (for spacing); not accepted at the
    start or end. (This is looser than Python, which only allows `_` between
    digits.)
  * When converted to a string:
    * No leading `+`.
    * No `_` spacing.
    * The non-finite values are `infinity`, `-infinity`, and `nan`.
    * Finite values follow the ECMAScript specification for converting a
      number to a string, [ECMA-262 `Number::toString(x, 10)`
      ](https://tc39.es/ecma262/#sec-numeric-types-number-tostring), with one
      exception, noted below. In summary:
      * The digits are the shortest sequence which uniquely identifies the
        value (minimal round-trip digits). Where more than one such sequence
        exists, the one closest to the value is used, with ties going to an
        even final digit. (ECMA-262 only recommends this tie-breaking; here it
        is required, so that all implementations agree.)
      * With `n` the position of the decimal point relative to those digits,
        values with `-6 < n <= 21` (that is, `10**-6 <= |value| < 10**21`,
        along with zero) are represented without an `e` exponent, and values
        outside that range are represented with one, as `d.ddde+NNN` or
        `d.ddde-NNN`. A single digit has no dot (`5e-324`). There is _always_
        a `+` or `-` on the exponent and no zero-padding of it.
    * The exception: a float is always distinguishable from an integer, so when
      the ECMAScript conversion would produce only digits (an integral value
      below `10**21`), a dot is appended: `1.`, `100.`, `-0.`, and
      `1000000000000000.`, but `1e+21`. There is no requirement for a digit
      after the dot.

* hash: `(# xyz9: 12384919ab-86_4901826edd #)`
  * General form for hashes, represented as a hash algorithm followed by a colon
    and then a hash value.
  * Algorithm tag can be unquoted if it is a valid identifier; otherwise it must
    be double-quoted as a string (including the empty string, though that is
    not expected to be useful in practice).
  * Hash payload is taken to be base64url-encoded (no padding allowed) if
    unmarked, or hex-bytes if written as a byte array (including delimiters).
    The payload must be non-empty. Base64url payloads must be canonical: any
    leftover bits in the final character must be zero (e.g. `AB` is a syntax
    error, whereas `AA` is fine).
  * `.tag` to get the algorithm tag (as a string).
  * `.bytes` to get the hash payload (as a byte array).
  * When converted to a string:
    * Always a single line (no matter what output format).
    * Algorithm tag only quoted if necessary.
    * Always base64url for the payload.

* instance: `(: MyType@123: { x: 876 } :)`
  * General form for type-tagged values.
  * Unquoted type tag syntax is an identifier followed optionally by an `@` and
    a whole number version (no leading zeros). Tag can be an arbitrary quoted
    string (including the empty string) if it doesn't fit the syntax.
  * Payload can be any value.
  * `.tag` to get the tag.
  * `.payload` to get the payload.

* integer: `76543`
  * Big integer, arbitrary length.
  * `-` prefix for negative numbers.
  * Optional `+` prefix for positive numbers.
  * Accepts `0x` prefix to denote hex. `+` or `-` goes _before_ `0x`. Lower and
    upper case are both accepted, for the `x` as well as the digits.
  * Accepts `0b` prefix to denote binary. `+` or `-` goes _before_ `0b`. Lower
    and upper case are both accepted for the `b`.
  * Accepts `_` in the middle of numbers (for spacing); not accepted at the
    start or end. Allowed after a `0x` or `0b` prefix.
  * When converting to a string, always plain decimal with no `_`s and no `+`
    prefix.

* null: `null`
  * Singleton type.

* record: `{ key: "value", otherKey: ["other", "value"] }`
  * Ad-hoc record form ("plain object" in JavaScript terms).
  * On output, keys are always sorted by Unicode code point order.
  * Unquoted key syntax allowed if the key is in identifier form _or_ in minimal
    whole number form (no leading zeros). Numeric-looking keys are nonetheless
    considered strings.
  * Quoted string syntax for keys can be used to represent arbitrary string
    keys.
  * Properties are always accessed with bracket syntax (`["key"]`) syntax, not
    dot syntax (not `.key`).
  * `.size` to get the count of properties.
  * When converting to a string:
    * Empty record always represented as `{}` no matter the conversion format.

* string: `"I am stringy!"`
  * Always double-quote-delimited.
  * Allows arbitrary Unicode content.
  * Recognizes backslash escapes: `\\` `\"` `\n` `\t` `\r`
  * Recognizes arbitrary Unicode value escape `\u{xxxx}`, where `xxxx` is the
    hex for any Unicode code point, _including unpaired surrogates._
  * Recognizes `\` followed by a newline to ignore the newline.
  * `.length` or `.size` can be applied to get the Unicode code point length
    (notably, not UTF-8 or UTF-16 length).
  * Square bracket syntax to retrieve values (single-character strings) by
    index.
  * When converted to a string, characters are output unescaped, except for
    ASCII control characters (`U+0000` through `U+001F`, and `U+007F` DEL) and
    unpaired surrogates, which are escaped. `\"`, `\\`, `\n`, `\r`, and `\t`
    use those forms; everything else that is escaped uses `\u{...}` with the
    minimal number of lower case hex digits (e.g. `\u{1}`, `\u{7f}`,
    `\u{d800}`).

* symbol: `@MySymbol`
  * Unquoted syntax is allowed if the symbol value is an identifier.
  * Quoted string syntax `@"MySymbol"` can be used for arbitrary symbol values
    (including empty `@""`).
  * `.string` can be applied to get the string value.

* undefined: `undefined`
  * Singleton type.

* TODO
  * set, possibly `[: value, value :]`.
  * map, possibly `{: key: value, key: value :}`.

**Note:** An "identifier" is a non-empty sequence of ASCII-alphanumeric
characters of length up to 256, which must start with an alpha (non-numeric)
character.

### Accessors

* `[key]` or `[index]` -- Gets the value based on a record key, array index,
  string index, or byte array index. Non-existent keys and indices (including
  negative indices and array holes) are errors.
* `.bytes` -- Gets the payload of a hash (as a byte array).
* `.length` -- Gets the length of an array, string, or byte array. `.length` is
  generally applicable to value types that have a defined order of elements.
* `.payload` -- Gets the payload of an instance.
* `.size` -- Gets the size (value count) of a record, array, string, or byte
  array. `.size` is generally applicable to value types that have a variable
  number of elements within them, whether or not ordered.
* `.string` -- Gets the "key string" of a symbol.
* `.tag` -- Gets the type tag of an instance, or the algorithm tag of a hash.
* `.type` -- Gets the type of any value, e.g. `integer` for an integer or
  (notably) `instance` for an instance (and not its tag). The type is
  represented as a string.

#### Access errors

The system reports an error due to:

* An attempt to access a key or index that doesn't exist on a value (including
  if the value has no keys or indices).
* An attempt to use a `.getter` form on a value which does not support that
  form.
