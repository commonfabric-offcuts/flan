Flan AST types: `Loop`
======================

```json5
#core.flan.ast.Loop@1 { expr :: Any }
```

`core.flan.ast.Loop@1`: a loop, which evaluates `expr` again and again,
forever, and does nothing with what each evaluation produces. Only an
escape ends it (or a runtime error, which it does not catch), so it is
always inside a block with a breaker; on its own it never produces
anything.

* `expr`: an expression.

There is no syntax for a `Loop` alone: a [`while`](../blocks.md#while) is
made of one, as in [from text to nodes](./from-text.md).
