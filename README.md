`fabrival` and `fvi`: Fabric Value tools
========================================

The Fabric Value tools implement reading, writing, access, and modification of
`FabricValue` data. They come both as a library called `fabrival` and as a
CLI tool called `fvi` ("Fabric Value Inspector"). `fvi` is notionally like `jq`
but for `FabricValue`, though the modification syntax is not particularly
related.

A `FabricValue` covers everything representable in JSON, a set of additional
types to cover further territory available in JavaScript (such as `undefined`,
symbols, byte arrays, and arbitrary-precision integers), a "quant" type for
a number with a unit, and a general "instance" type for type-tagged data. It has its own text syntax, the Fabric
Value syntax (FVAL, files `.fval`), which resembles JSON and JavaScript where
that is convenient and deliberately diverges where it isn't. The syntax, the
canonical output forms, and the expression language, Flan, are all specified
in the [manual](./docs/manual).

The reference implementation is pure JavaScript (ECMAScript 2026). The project
also has the start of an implementation in Rust. The project can be built as
both a standalone CLI and in library form for POSIX, WASM, and browser
environments. (See the `README.md` files in the `src` subdirectories for more
detail.)

## A taste

`fvi` reads values and writes them back in canonical form, by default "simple
indented" and optionally compact:

```
$ fvi <<<'#Donut@2 { filled: false, coated: true, id: 0x2a }'
#Donut@2 {
  coated: true,
  filled: false,
  id: 42
}

$ fvi --write-format=compact <<<'[ 1, "x", null, void * 2, #0x[01ab] ]'
[1,"x",null,void*2,#0x[01ab]]
```

An expression argument picks out part of each value:

```
$ fvi 'value.payload["coated"]' <<<'#Donut@2 { filled: false, coated: true }'
true
```

## Where to look

* [`docs/manual`](./docs/manual): the manual, covering the
  [data model](./docs/manual/data-model/README.md) (each type's syntax,
  output, and accessors, and hashing), the formats
  ([FVAL1](./docs/manual/formats/fval1/README.md) with its lexical structure,
  output forms, and grammar; [FVJ1](./docs/manual/formats/fvj1.md);
  [JSON](./docs/manual/formats/json.md);
  [`debug`](./docs/manual/formats/debug.md)),
  [Flan](./docs/manual/flan/README.md) (the language), the
  [runtime library](./docs/manual/runtime/README.md), the
  [`fvi` CLI tool](./docs/manual/fvi/README.md), the
  [`fabrival` library](./docs/manual/fabrival.md), and the
  [limits](./docs/manual/limits.md) of the formats and of this
  implementation.
* [`docs/development`](./docs/development): building, testing, coding
  guidelines, and implementation notes.
* [`conformance`](./conformance): the implementation-independent conformance
  suite, which every implementation of `fvi` must pass.
* `src/*/README.md`: what each implementation tree delivers.

## Status

The syntax and semantics are settled enough to implement against, and the
conformance suite is in place. The implementations themselves are in progress.
Not yet specified anywhere: the modification syntax (the "modification" half of
the tools' purpose), and possible future types such as a set and a map.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project:
  the source of the data model, the FVJ1 wire format
  (`docs/specs/space-model-formal-spec/3-json-encoding.md`), the hash byte
  format (`2-hash-byte-format.md`), and the conformance fixtures this project
  imports; `1-fabric-values.md` defines the values themselves.
* [`lactoserv`](https://github.com/danfuzz/lactoserv) (Dan Bornstein): the
  source of this project's code style, package layout, lint configuration,
  and checked-in `npm` lockfiles.
* Specifications the implementation adheres to, each cited by the package that
  uses it: FIPS 180-4 (SHA-256), RFC 3629 and the Unicode Standard section 3.9
  (UTF-8), RFC 4648 section 5 (base64url), RFC 8259 (JSON), ECMA-262 (number
  formatting), IEEE 754 (floats), ECMA-48 and ISO/IEC 8613-6 (terminal color),
  and xterm's control sequences.
* Tooling: Node.js, [`@noble/hashes`](https://github.com/paulmillr/noble-hashes)
  (Paul Miller, MIT), Jest, Playwright, and esbuild.
