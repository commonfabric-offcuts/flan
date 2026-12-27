@this/data-model
================

The in-memory representation of `FabricValue`s: `BaseFabricValue`, its
fifteen concrete datatype classes, and the classes of the two types of
identity-bearing object, which are values and are not data: `FabricIota` and
`FabricFunction`; `FabricClass`, the class of classes (an object's class is
its JS class's static `CLASS`, made by `FabricClass.define()`; `Any`, the
root, and `Class` are `FabricClass`'s own statics); `IotaFactory`, the
maker of the `iota`s a program makes, of which a vat has one; `SystemIotas`,
the `iota`s of the system's own things, numbered by their unique names; and
`JsValueUtil`, the conversions between plain JS values and Fabric values
which the implementation's JS code uses to hand data to Flan code and take
it back.

## Arrays and their holes

A `FabricArray` can be 2^32 - 1 slots long and hold a handful of elements, so no
operation on one takes longer in proportion to the number of its holes: a run of
holes is held as a count. The elements are held in small pieces, in a tree which
arrays made of one another share (see "Arrays" in the [implementation
notes](../../../docs/development/implementation-notes.md#arrays)). Only
`FabricArray` touches that storage (it is `#private`). Everything else visits an
array through `items()`, a cursor over its elements and maximal runs of holes in
order, or reads one index with `getElseNull()`, and builds one with
`FabricArray.Builder`, which takes a run of holes as a count. Code which goes
through all of an array uses the cursor, since each index by itself takes a walk
down the tree. The constructor also takes a JS array with holes (absent
indices), which it copies by its present indices.

## Blobs and their buffers

A `FabricBlob` holds its bytes in arrays, in a tree as an array's elements are.
One which is made at once has them in one array, however long, and one which is
made of others shares theirs (see "The text of strings" in the [implementation
notes](../../../docs/development/implementation-notes.md#the-text-of-strings)).

It is immutable because nothing outside it can reach the arrays: the
constructor copies the array it is given, and every ordinary way of reading it
copies out (`value`, `copyInto()`). Three named exceptions skip a copy.
`FabricBlob._unsafe_adoptBuffer()` adopts a buffer its
caller hands over, taking over the array's `ArrayBuffer` and so detaching the
caller's array (and any other view of that `ArrayBuffer`), so the caller must
have made the array itself, shared it with nothing, and never use it again; the
readers use it for the arrays they decode into. `_unsafe_borrowPieces()` lends
out the arrays that hold the bytes, uncopied, to a consumer that only reads them
during the call and neither keeps nor exposes them (the hashers); a write to one
would change an immutable value. `_unsafe_borrowBuffer()` does the same for a
consumer which needs the bytes, or a range of them, in one array (the writers'
encoders), and makes a copy only if they are in more than one. The linter allows
`_unsafe_*` members only in the files listed in `src/eslint.config.mjs`
(`unsafeAccessFiles`), so that a new use is a deliberate one.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md):
  the data model this package represents, its type set, and its equality rules
  ([section
  6.7](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#67-value-equality),
  under which `nan` equals itself and `-0.0` does not equal `0.0`, as
  `Object.is()` has it).
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md),
  [section
  5](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#5-object-key-sorting):
  a record's keys in the order of their UTF-8 bytes, which is the code point
  order `FabricRecord` keeps them in.
* The `labs` project's
  [`sparse-array-preservation.md`](../../../archive/labs/docs/specs/sparse-array-preservation.md):
  arrays with holes as JS arrays with absent indices, which is what
  `FabricArray`'s constructor takes.
* The `labs` project `base/bytes/src/buffers.ts`: `toOwnedUint8Array()`,
  whose conditions for taking over a ceded buffer
  `FabricBlob._unsafe_adoptBuffer()` follows.
* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/) binary64: the
  `float` type's values.
* [ECMA-262](https://tc39.es/ecma262/#sec-array-exotic-objects) section
  10.4.2, Array Exotic Objects: `ArrayCreate()`'s bound of 2^32 - 1 on an
  array's length, which `FabricArray.MAX_LENGTH` is.
* [ECMA-262](https://tc39.es/ecma262/#sec-numeric-types-number-exponentiate)
  section 6.1.6.1.3, `Number::exponentiate`: the special cases of a `float`'s
  `**`, which `FabricFloat` gets, with every other power correctly rounded,
  from `@this/util`'s `FloatPow`.
* The engines' bounds on a `bigint`: SpiderMonkey's `BigInt::MaxBitLength`,
  in `js/src/vm/BigIntType.h`, and JavaScriptCore's
  `JSBigInt::maxLengthBits`, in `Source/JavaScriptCore/runtime/JSBigInt.h`,
  each `1024 * 1024` bits; V8's `BigInt::kMaxLengthBits`, in
  [`src/objects/bigint.h`](https://github.com/v8/v8/blob/14.6.202.34/src/objects/bigint.h)
  (V8 14.6, the engine of Node 26), `1 << 30`, and its later
  `BigInt::kMaxBits`, in [`src/objects/bigint.h`](https://github.com/v8/v8/blob/306320cb693aa7994922877db1296077606009c8/src/objects/bigint.h)
  (V8 `main`), `((1 << 30) - 1) / 64 * 64` on a 64-bit host.
  `FabricInt.MAX_BITS` is 2^19, half the least of these, as a margin under
  all of them.
* The manual's `docs/flan/values.md`, and the pages of the built-in classes, in
  `src/flan-system/skeletons/core/base/`: the authority on each type and its
  methods, those of `iota` and `object` among them
  (`FabricObject`, with a subclass for each kind of object: `FabricFunction`
  here, and `@this/std-core`'s `FabricOutputStream` and
  `FabricInputStream`).
* `@this/text-width`: the measure behind a string's `.displayWidth`.
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0), the
  pseudo-random number generator the `FabricArray` test transcribes, as the
  tester's `bench/documents.js` does (see the tester's `README.md`).
* Java's `Double.compareTo()`, as its
  [documentation](https://docs.oracle.com/en/java/javase/27/docs/api/java.base/java/lang/Double.html#compareTo(java.lang.Double))
  (Java SE 27) states it: `NaN` equal to itself and greater than every other
  `double`, positive infinity included, and `-0.0` less than `0.0`. The order
  `FabricFloat._impl_compare()` gives `float`s among all values is based on
  it; the `labs` specifications do not place `-0.0` and `nan`.
