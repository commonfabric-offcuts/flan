Loading system Flan already parsed
==================================

Having the build hold the AST of each module of [system
Flan](../../src/flan-system/README.md), and not only its text.

Much of the system is written in Flan: `fvi` itself, `core:options`, and part of
`core:tty`. An implementation ships the modules' text, and parses and checks
each the first time a run uses it. So every run of `fvi`, and of a program which
imports one of those sources, does that work again, on text which was settled
when the implementation was built.

The reason is the time it takes to start. In the JS implementation, on one
machine, `fvi --no-read 1` took about 180 ms, Node's own start included, of
which parsing the modules it uses was about 40 ms. With no parsing to do, `fvi`
might start in less time than it did when its command line was handled in JS.

Decided so far: nothing beyond the direction. The time was accepted when `fvi`'s
command line moved into Flan, with this as a way to recover it.

Open:

* **The form of what is embedded,** and how long an AST takes to make from it,
  which must be well under the time to parse the text. An AST written as
  [FVAL1](../formats/fval1/README.md) would be parsed again, only as another
  language. [Lazy AST payloads](./lazy-ast-payloads.md) would help here too, and
  a [bytecode](./bytecode.md) would be a better thing to embed than an AST.
* **Whether it matters in the Rust implementation,** where parsing, compiling,
  and using several of these modules took about 14 ms.
* **What is checked when.** The checks which parsing makes would be made by the
  build, and a run would trust what it finds.

It is apart from [sharing `core:` modules across
vats](./sharing-core-modules.md), which is about evaluating a module once, and
not about parsing it.
