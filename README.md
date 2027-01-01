`flan` and `fvi`: Fabric Value tools
====================================

**This project is an experimental work in progress, not meant for production
use.** Its syntax, semantics, and interfaces change freely from one version to
the next.

The Fabric Value tools implement reading, writing, access, and modification of
`FabricValue` data. They come as a library called `flan`, as a CLI tool called
`fvi` ("Fabric Value Inspector"), and as a CLI tool called `flan`, which runs
programs in the language Flan. `fvi` is notionally like `jq` but for
`FabricValue`.

The manual is published [on the
web](https://commonfabric-offcuts.github.io/flan/), with Flan highlighted. It
begins with [the language](https://commonfabric-offcuts.github.io/flan/flan/),
and has a [reference](https://commonfabric-offcuts.github.io/flan/core/) to the
namespaces which a program imports from.

"Flan" is short for "Flannel", a nod to the fabric theme that runs through
the system. It is also the name of a tasty treat loved by @danfuzz, which is
not entirely a coincidence.

A `FabricValue` covers everything representable in JSON, a set of additional
types to cover further territory available in JavaScript (such as `undefined`,
symbols, byte arrays, and arbitrary-precision integers), a "quant" type for a
number with a unit, a "message" type for a method call with its target taken
away, a "char" type for a single character, and a general "pickle" type for
type-tagged data. It has its own text syntax, the Fabric Value syntax (FVAL,
files `.fval`), which resembles JSON and JavaScript where that is convenient and
deliberately diverges where it isn't (see [differences from JavaScript and
TypeScript](./docs/flan/differences-from-javascript.md)). The syntax, the
canonical output forms, and the language, Flan, are all specified in the manual.

There are two implementations. The manual is the authority for both, and each is
checked against it alike. The JavaScript implementation (ECMAScript 2026)
provides the library, which runs on Node and in a browser, and the `fvi` and
`flan` CLI tools, which can also be built as standalone binaries. The Rust
implementation provides the library as a Rust crate, `flan` and `fvi` as native
binaries, and `fvi` as a WASI build too. Both pass the same conformance suite,
which is run against the JavaScript and the native Rust binaries for each
change. The aim is for the Rust to provide the library as a WASM component too,
and, through JavaScript bindings over that component, the library and `fvi`
again for Node and the browser. (See the `README.md` files in the `src`
subdirectories for more detail.)

## A taste

`flan` runs a program, or, given none, starts an interactive session, which
writes the value of each entry in canonical form:

```console
$ flan
> #Donut@2 { filled: false, coated: true, id: 0x2a }
#Donut@2 {
  coated: true,
  filled: false,
  id: 42
}
> fn square(x :: Int) :: Int => x * x
> square(12)
144
> [1, 2, 3].map(fn (-, x) => square(x))
[
  1,
  4,
  9
]
> square("x")
(entry #5):1:1-11: The value must be accepted by `Int`; got a value of class `String`.
```

Classes define their own methods and operators:

```console
$ flan
> class Point {
|   const x
|   const y
|
|   constructor(x :: Int, y :: Int) {}
|
|   public "op +"(p :: Point) :: Point => new Point(x + p.x, y + p.y)
|   public "get x"() :: Int => x
|   public "get y"() :: Int => y
| }
> const p = new Point(1, 2) + new Point(10, 20)
> p.x
11
> p.y
22
```

To build it and try it yourself, see the
[quick start](./docs/development/README.md#quick-start).

## Where to look

* [`docs`](./docs/README.md): the manual, covering
  [Flan](./docs/flan/README.md) (the language) and the [data
  model](./docs/flan/values.md) of its values, the
  [formats](./docs/formats/README.md) (FVAL1, FVJ1, JSON, and the `debug` form),
  the [tools](./docs/tools/README.md) (the `flan` and `fvi` commands, and the
  `flan` library), and the [limits](./docs/limits.md) of the formats, of the
  language, and of each implementation. It begins with a list of all of its
  pages.
* [`src/flan-system`](./src/flan-system): Flan source which is part of the
  implementation. Its doc comments are the manual's
  [reference](https://commonfabric-offcuts.github.io/flan/core/) to the
  namespaces which a Flan program imports from, and to the built-in classes,
  including the class of each type of the data model.
* [`src/examples`](./src/examples): programs written in Flan, which show what it
  can do.
* [`src/vendor`](./src/vendor): data from elsewhere which the implementations
  are built from, as published, under its own license: Unicode's data files.
* [`docs/development`](./docs/development): a quick start, building, testing,
  coding guidelines, and implementation notes.
* [`conformance`](./conformance): the implementation-independent conformance
  suite, which every implementation of `fvi` must pass.
* `src/*/README.md`: what each source tree delivers: the implementations, the
  test tooling (`src/tester`), and the editor tooling (`src/editors`), with
  Tree-sitter grammars for Flan, FVAL1, and the conformance case files, and a
  Zed extension.
* [`archive`](./archive): copies of the specification of the data model, which
  is this project's canonical reference for it, and of its conformance fixtures,
  from the Common Fabric [`labs`](https://github.com/commonfabric/labs) project.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project: the
  [source of the data model](./docs/flan/values.md#where-the-model-comes-from),
  the FVJ1 wire format
  ([`3-json-encoding.md`](./archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md)),
  the hash byte format
  ([`2-hash-byte-format.md`](./archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md)),
  and the conformance fixtures this project imports;
  [`1-fabric-values.md`](./archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md)
  defines the values themselves. Those three documents are copies, in the
  [archive](./archive/README.md), and the copies are what this project follows.
* [`lactoserv`](https://github.com/danfuzz/lactoserv) (Dan Bornstein): the
  source of this project's code style, package layout, lint configuration,
  and checked-in `npm` lockfiles.
* Specifications the implementation adheres to, each cited by the package that
  uses it: FIPS 180-4 (SHA-256), RFC 3629 and the Unicode Standard section 3.9
  (UTF-8), the WHATWG Encoding Standard (UTF-8 decoding), RFC 4648 section 5
  (base64url), RFC 8259 and ECMA-404 (JSON), ECMA-262 (number formatting),
  IEEE 754 (floats), UAX #11 and UAX #29 (text width), ECMA-48 and ISO/IEC
  8613-6 (terminal color), xterm's control sequences, ITU-R BT.601 (the
  terminal background's luma), RFC 9923 (the FNV-1a hash, in the tester), and
  the POSIX utility syntax guidelines and GNU's long options (the command
  lines).
* Tooling: Node.js, [`@noble/hashes`](https://github.com/paulmillr/noble-hashes)
  (Paul Miller, MIT), Jest, Playwright with Chromium, esbuild, `chai` and
  `@vitest/expect`, ESLint, the TypeScript compiler (over JSDoc), Graphviz
  through `@viz-js/viz`, and, for the Rust tree, Cargo, `wit-bindgen`,
  `wasm-tools`, and Wasmtime.
