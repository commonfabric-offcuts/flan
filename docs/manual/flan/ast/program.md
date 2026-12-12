Flan AST types: `Program`
=========================

```json5
#core.flan.ast.Program@1 { imports? :: [...Any], body :: Any, doc? :: String }
```

`core.flan.ast.Program@1`: a [program](../programs.md#programs), the root of
the AST a program parses to, and never inside another node. It is not an
expression: nothing evaluates to a program. Its `imports` bind their names
around its `body` (each, as a `const` would, to what its source binds; see
[`Import`](./import.md)), found once, when the program is prepared for
evaluation, before anything is evaluated; the body is a scope inside
theirs, so a name the body binds hides an import of the same name.

What the body is depends on how the program is run: the
[`Block`](./block.md) a program `flan` runs is, without its braces (or, for
`flan --eval`, a lone expression); or the [`Function`](./function.md) a
[top-level program](../programs.md#top-level-programs), as `fvi` runs one, is,
which is called with each value the program runs against (so its imports are
around the function, found once for all of the values). That function binds
its parameters, and no name of its own.

* `imports`: `Import`s, in order. Not present if there are
  none. No name is bound twice among them.
* `body`: an expression.
* `doc`: the text of the file's
  [doc comment](../doc-comments.md#doc-comments).
