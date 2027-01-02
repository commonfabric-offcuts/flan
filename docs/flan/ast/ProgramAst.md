Flan AST types: `ProgramAst`
============================

```ts
type ProgramAst = #core.flan.ast.Program@1 {
  project :: ?{ suffixes :: Record },
  imports :: ?[...ImportAst],
  moduleExports :: ?[...ModuleExportAst],
  body :: ExpressionAst, exports :: ?[...Symbol], doc :: ?String
}
```

`core.flan.ast.Program@1`: a [program](../programs.md#programs), the root of
the AST a program parses to, and never inside another node. Its `imports` bind
their names around its `body` (each, as a `const` would, to what its source
binds; see [`Import`](./ImportAst.md)), found once, when the program is prepared
for evaluation, before anything is evaluated.

No import has a name which the body declares at its top: in the `vars` or the
`funcs` of the `Block` which the body is, or for a top-level program, as an
argument of the function which it is or in the `Block` in that. A scope inside
the top, such as a nested `Block`, may bind the name again, which hides the
import there.

In text, no declaration at the program's top may have an import's name, even one
which a parse puts in a nested `Block`, as it does one after a statement (see
[from text to nodes](./from-text.md)).

What the body is depends on how the program is run. For a program which `flan`
runs, it is a [`Block`](./BlockAst.md), which has no braces in the text (or, for
`flan --eval`, it can be a lone expression). For a [top-level
program](../programs.md#top-level-programs), as `fvi` runs one, it is a
[`Function`](./FunctionAst.md), which is called with each value that the program
runs against. So the program's imports are around the function, and are found
once for all of the values. That function binds its arguments (each a `required`
`Arg` with no `guard`, the first of them the emit function), has no
`resultGuard`, and binds no name of its own. A
[module](../imports.md#modules) is a program too, whose body is a `Block` with
no result at its top level, and which has `exports`.

* `project`: the record of the [declaration of the program's
  project](../imports.md#declaring-a-project). Not present if there is no
  declaration; a module can't have one. The span of the program covers the
  declaration, which has no span of its own.
* `imports`: the imports, in order. Not present if there are none. No name
  is bound twice among them.
* `moduleExports`: the [modules which it
  exports](../imports.md#exporting-a-module), each a
  [`ModuleExport`](./ModuleExportAst.md), in order. Not present if there are
  none. None has the `name` of another. Only a module or a project file can have
  any.
* `body`: the body, as above.
* `exports`: a module's: the names of what it exports, in the order its text
  writes them, each the name of a `const` (a `VarDef` without `mutable` or
  `opt`), a function, or a class which the `body` defines at its top level (its
  own, or in a `Block` nested in it as a declaration after a statement nests
  one; see [from text to nodes](./from-text.md)), none twice. Not present if
  there are none; with any, the `body` is a `Block` with no `result` at its top
  level. If a program with `exports` is run as a program, the `exports` have no
  effect.
* `doc`: the text of the file's
  [doc comment](../doc-comments.md#doc-comments).
