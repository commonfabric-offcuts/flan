Flan AST types: `SuperConstruct`
================================

```json5
#core.flan.ast.SuperConstruct@1 { args :: Any, keywords? :: Any }
```

`core.flan.ast.SuperConstruct@1`: the call of a superclass's construction,
`super(<args>)`, which runs the superclass's `instanceConstructor` on the
object being made, rather than making a new one (as `new` does). It passes
its arguments as a call whose message is made as it runs passes its own
(see [`Call`](./call.md#calls-whose-message-is-made-as-they-run)). It stands only as a statement
of a class's `instanceConstructor` (see [`Class`](./class.md)).

* `args`: an expression, which evaluates to an `array`: the positional
  arguments.
* `keywords`: an expression, which evaluates to a `record`: the keyword
  arguments. Not present if there are none.
