A bytecode
==========

Compiling Flan programs to a bytecode of Flan's own, and running that,
rather than evaluating prepared ASTs as the JS implementation does today.

The reasons, most important first:

* Performance. Today evaluation walks a tree of objects, one per AST node,
  with a fixed cost on every call besides; a bytecode removes much of that.
* Narrower requirements on new implementations. With one bytecode shared
  by implementations, a new implementation can be bootstrapped from an
  existing one (an existing implementation compiles, the new one need only
  run the bytecode), so fewer parts have to be written anew for each.
* Deeper recursion. [Recursion depth](../limits.md#recursion-depth) is
  guaranteed to 256 calls, set to what the JS platform allows today: each
  Flan call costs a JS stack frame per node between a function's body and
  its recursive call. With a bytecode, a Flan call would not use the host's
  stack, and the guarantee could rise toward 1000.

Decided so far:

* The JS implementation would compile to the bytecode and run it; a Rust
  implementation would run the same bytecode; a WASM implementation would
  compile to WASM directly, not run a bytecode interpreter in WASM.
* Until then, the recursion guarantee stays at 256 calls.

Open: the bytecode's design; and, as a stopgap for depth alone, a larger
stack for evaluation (in the JS implementation, a worker thread with a
larger stack, since raising the main thread's stack size past what the
platform provides crashes instead of failing cleanly).
