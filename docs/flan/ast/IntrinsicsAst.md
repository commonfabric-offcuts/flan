Flan AST types: `IntrinsicsAst`
===============================

```ts
type IntrinsicsAst = #core.flan.ast.Intrinsics@1(null)
```

`core.flan.ast.Intrinsics@1`, whose payload is `null` (so it has no span): the
[intrinsics
object](../../../src/flan-system/skeletons/core/base/Intrinsics.flan), the
target of the calls the comparison, arithmetic, bitwise, coercion, and
instance-test operators, templates, spreads, messages, and the pickle, array,
and record literals with an expression in them parse to. See [the intrinsics
object](./intrinsics-object.md).
