@this/data-model
================

The in-memory representation of `FabricValue`s: `BaseFabricValue`, its
thirteen concrete datatype classes, `FabricGlobals` (the runtime
library's `globals`, an `instance` subclass tagged `core.Globals` rather than
a type), and the classes of the two types of identity-bearing object, which
are values and are not data: `FabricIota` and `FabricFunction`.

## Arrays and their holes

`FabricArray` stores its elements as the Common Fabric
[`labs`](https://github.com/commonfabric/labs) data model does: a frozen JS
array in which a hole is an absent index. Such an array can be 2^32 - 1
slots long and hold a handful of elements, so every operation on one costs
in proportion to its elements and its runs of holes, never to its length.
To keep it so, only `FabricArray` touches that storage (it is `#private`),
and nothing there applies a JS builtin that walks every index (`forEach`,
`slice`, spread, `for...of`, `Array.from`, and the like); the linter checks
`FabricArray.js` for them. Everything else visits an array through
`items()`, a cursor over its elements and maximal runs of holes in order,
or reads one index with `getElseNull()`, and builds one with
`FabricArray.Builder`, which takes a run of holes as a count. The
constructor also takes a JS array with holes, which it copies by its present
indices.

## Blobs and their buffers

A `FabricBlob` is immutable because nothing outside it can reach the array
that holds its bytes: the constructor copies the array it is given, and
every ordinary way of reading it copies out (`value`, `copyInto()`). Two named
exceptions skip a copy. `FabricBlob._unsafe_adoptBuffer()` adopts a buffer its
caller hands over, taking over the array's `ArrayBuffer` and so detaching the
caller's array (and any other view of that `ArrayBuffer`), so the caller must
have made the array itself, shared it with nothing, and be done with it; the
readers use it for the arrays they decode into. `_unsafe_borrowBuffer()` lends
out the value's own buffer, the array that holds its bytes, uncopied, to a
consumer that only reads it during the call and neither keeps nor exposes it
(the hashers and the writers' encoders); a write through it would change an
immutable value. The linter allows
`_unsafe_*` members only in the files listed in `src/eslint.config.mjs`
(`unsafeAccessFiles`), so that a new use is a deliberate one.

## References

* The `labs` project
  `docs/specs/space-model-formal-spec/1-fabric-values.md`: the data model this
  package represents, its type set, and its equality rules.
* The `labs` project `docs/specs/sparse-array-preservation.md`: arrays with
  holes as JS arrays with absent indices, which `FabricArray` follows.
* The `labs` project `base/bytes/src/buffers.ts`: `toOwnedUint8Array()`,
  whose conditions for taking over a ceded buffer
  `FabricBlob._unsafe_adoptBuffer()` follows.
* IEEE 754 binary64: the `float` type's values.
* The manual's `docs/manual/data-model/`: the authority on each type's
  methods; and `docs/manual/runtime/`, on those of `iota` and `object`
  (`FabricObject`, with a subclass for each kind of object: `FabricFunction`
  and `FabricStream`), and on the print options (`PrintFormat`, with a
  `PrintStyle` for the style options, and `PrintTextStyle` for
  `printStr()`'s).
* `@this/text-width`: the measure behind a string's `.displayWidth`.
