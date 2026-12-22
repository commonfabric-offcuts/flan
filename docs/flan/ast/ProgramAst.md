Flan AST types: `ProgramAst`
============================

```ts
type ProgramAst = #core.flan.ast.Program@1 {
  imports :: ?[...ImportAst], body :: ExpressionAst, exports :: ?[...Symbol],
  doc :: ?String
}
```

`core.flan.ast.Program@1`: a [program](../programs.md#programs), the root of
the AST a program parses to, and never inside another node. Its `imports`
bind their names
around its `body` (each, as a `const` would, to what its source binds; see
[`Import`](./ImportAst.md)), found once, when the program is prepared for
evaluation, before anything is evaluated; the body is a scope inside
theirs, so a name the body binds hides an import of the same name.

What the body is depends on how the program is run: the [`Block`](./BlockAst.md)
a program `flan` runs is, without its braces (or, for `flan --eval`, a lone
expression); or the [`Function`](./FunctionAst.md) a [top-level
program](../programs.md#top-level-programs), as `fvi` runs one, is, which is
called with each value the program runs against (so its imports are around the
function, found once for all of the values). That function binds its arguments
(each a `required` `Arg` with no `guard`), has no `resultGuard`, and binds no
name of its own. A [module](../../manual/runtime/imports.md#modules) is a
program too, whose body is a `Block` with no result at its top level, and which
has `exports`.

* `imports`: the imports, in order. Not present if there are none. No name
  is bound twice among them.
* `body`: the body, as above.
* `exports`: a module's: the names of what it exports, in the order its text
  writes them, each the name of a `const` (a `VarDef` without `mutable`), a
  function, or a class which the `body` defines at its top level (its own,
  or in a `Block` nested in it as a declaration after a statement nests one;
  see [from text to nodes](./from-text.md)), none twice. Not present if
  there are none; with any, the `body` is a `Block` with no `result` at its
  top level. A program with `exports` run as a program exports nothing to
  anything.
* `doc`: the text of the file's
  [doc comment](../doc-comments.md#doc-comments).
