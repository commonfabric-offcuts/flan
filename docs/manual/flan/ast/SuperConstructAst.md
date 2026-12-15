Flan AST types: `SuperConstructAst`
===================================

```ts
type SuperConstructAst = #core.flan.ast.SuperConstruct@1 {
  args :: ExpressionAst, keywords? :: ExpressionAst
}
```

`core.flan.ast.SuperConstruct@1`: the call of a superclass's construction,
`super(<args>)`, which runs the superclass's `instanceConstructor` on the
object being made, rather than making a new one (as `new` does). It passes
its arguments as a call whose message is made as it runs passes its own
(see [`Call`](./CallAst.md#calls-whose-message-is-made-as-they-run)). It stands only as a statement
of a class's `instanceConstructor` (see [`Class`](./ClassAst.md)).

* `args`: the positional arguments' expression, which evaluates to an
  `array`.
* `keywords`: the keyword arguments' expression, which evaluates to a
  `record`. Not present if there are none.
