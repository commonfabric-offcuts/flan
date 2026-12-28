Flan AST types: `ModuleExportAst`
=================================

```ts
type ModuleExportAst = #core.flan.ast.ModuleExport@1 { name :: Symbol }
```

`core.flan.ast.ModuleExport@1`: an [export of a
module](../imports.md#exporting-a-module), `export module foo`, by the module which
it is directly in, or by the project file. It is one of the `moduleExports` of a
[`Program`](./ProgramAst.md), and binds no name.

* `name`: the module's name, an identifier, which is the last part of its whole name.
