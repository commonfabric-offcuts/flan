`fvi`: Fabric Value Inspector
=============================

Fabric Value Inspector, or `fvi`, is a reader, writer, and modifier of
`FabricValue` data. It is notionally like `jq` but for `FabricValue`,
though the modification syntax is not particularly related.

Its reference implementation is pure JavaScript (ECMAScript 2026). It also has
an implementation in Rust. It is shipped as both standalone CLI binaries for
the `fvi` utility as well as in the form of a WebAssembly (WASM) library.

## Quick guide (examples)

### Parse and rewrite

#### Simple indented form

Defaults to "simple indented form" with two-space indents. Also works with
`--format=simple-indented`.

Defaults to reading a single value from stdin. Value can be instead taken from
an option as `--value=<value>`.

```
$ fvi <<<'undefined'
undefined

$ fvi --format=simple-indented <<<'true'
true

$ fvi --value='123'
123

$ fvi <<<'"blorp"'
"blorp"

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

$ fvi <<<'{: Donut@2: { filled: false, coated: true } :}'
{:
  Donut@2: {
    coated: true,
    filled: false
  }
:}
```

#### Compact single-line form.
`--format=compact` for "compact single-line" form.

```
$ fvi --format=compact <<<'[ 10, 20 ]'
[10,20]

$ fvi --format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}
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

$ fvi 'value.x <<<'{ x: 10.2, y: 56.7 }'
10.2

$ fvi 'value["x"] <<<'{ x: 10.2, y: 56.7 }'
10.2

$ fvi 'value[1].x[2]' <<<'[null, { x: [0, 10, 20] }]'
20

$ fvi 'value.type' <<<'{: Donut@2: { filled: false, coated: true } :}'
"Donut@2"

$ fvi 'value.payload.filled' <<<'{: Donut@2: { filled: false, coated: true } :}'
false
```
