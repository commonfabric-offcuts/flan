Archive
=======

Copies of files from other projects, kept here so that they stay available even
if they are changed or removed there. Nothing in this project is built from
them.

They are not to be edited: each is kept exactly as it was, byte for byte, its
mistakes included. The project's checks of its own documentation leave them out.

## `labs/`

From the Common Fabric [`labs`](https://github.com/commonfabric/labs) project:
the specification of the Fabric value model, which is this project's [canonical
reference](../docs/flan/values.md#where-the-model-comes-from) for its data
model, and not what `labs` itself has now; the fixtures by which an
implementation of FVJ1 or of FID1 can be checked; and a document on arrays with
holes, which this project's arrays follow.

Every file is as it was at commit
[`0038f47fce3bf14f2f4ca7d244e632d51051ef65`](https://github.com/commonfabric/labs/tree/0038f47fce3bf14f2f4ca7d244e632d51051ef65),
of 2026-12-19, and at the same path here, under `labs/`, as it was there. It is
the last commit before the specification and the document on arrays were moved
out of the project's active documents, to `docs/history/specs/`, by
[`08fa7a23e2429f3653839c5113b3d929d7bd41d8`](https://github.com/commonfabric/labs/commit/08fa7a23e2429f3653839c5113b3d929d7bd41d8).
That commit left the fixtures where they were.

A path into code, in any of these documents, is into the tree of that commit,
such as
[`runtime/runner/src/traverse.ts`](https://github.com/commonfabric/labs/blob/0038f47fce3bf14f2f4ca7d244e632d51051ef65/runtime/runner/src/traverse.ts).

* [`docs/specs/space-model-formal-spec/`](./labs/docs/specs/space-model-formal-spec/README.md):
  the specification.
  * [`1-fabric-values.md`](./labs/docs/specs/space-model-formal-spec/1-fabric-values.md):
    the values, and the syntax of type tags.
  * [`2-hash-byte-format.md`](./labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md):
    the bytes which are hashed for a value's FID1.
  * [`3-json-encoding.md`](./labs/docs/specs/space-model-formal-spec/3-json-encoding.md):
    FVJ1.
  * [`4-realm-encoding.md`](./labs/docs/specs/space-model-formal-spec/4-realm-encoding.md):
    an encoding for passing values between JavaScript realms, which this project
    has no counterpart of.
* [`docs/specs/sparse-array-preservation.md`](./labs/docs/specs/sparse-array-preservation.md):
  what a hole in an array is in JavaScript, and how the code of `labs` keeps one
  from becoming an `undefined`.
* `base/data-model/test/fixtures/`: the conformance fixtures, each a JSON file
  with a document which describes it.
  * `fvj1-conformance.json`, for FVJ1: see
    [`fvj1-conformance.md`](./labs/base/data-model/test/fixtures/fvj1-conformance.md).
  * `hash-conformance.json`, for FID1: see
    [`hash-conformance.md`](./labs/base/data-model/test/fixtures/hash-conformance.md).
  * [`value-probes.md`](./labs/base/data-model/test/fixtures/value-probes.md):
    the notation which the two share.

Two links in the specification are to documents of `labs` which are not here:
`../space-model/1-data-model.md`, in its `README.md`, and
`../pattern-construction/node-factory-shipping.md`, in `1-fabric-values.md`.

The license of `labs` is the same as [this project's](../LICENSE.md), with the
same copyright holder.

### Implementing FVJ1 or FID1

Both start from `1-fabric-values.md`: its [type
universe](./labs/docs/specs/space-model-formal-spec/1-fabric-values.md#12-type-universe)
has the values, and its section on [type
tags](./labs/docs/specs/space-model-formal-spec/1-fabric-values.md#25-type-tags)
the syntax of a tag. Then:

* **For FVJ1,** `3-json-encoding.md` specifies the format, and
  `fvj1-conformance.json` has the cases to check an implementation by.
* **For FID1,** `2-hash-byte-format.md` specifies the bytes and the digest, and
  `hash-conformance.json` has the cases. It writes each value as FVJ1, so a
  reader of FVJ1 comes first.

### The same fixtures in the conformance suite

This project's [conformance suite](../conformance/README.md) has cases generated
from copies of its own of the two JSON files, which are identical to these:

* `conformance/labs/fvj1-fixture.json` is `fvj1-conformance.json`.
* `conformance/labs/hash-fixture.json` is `hash-conformance.json`.

The suite uses its own copies, and not these.
