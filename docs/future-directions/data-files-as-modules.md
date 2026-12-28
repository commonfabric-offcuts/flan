Data files as modules
=====================

Letting a file of data be a [module](../flan/imports.md#modules) of a
[project](../flan/imports.md#projects), so that code imports the data as it
imports anything else. JavaScript does this for JSON. The project would state
which suffix its data files have, as it does for its other modules:

```scala
project { suffixes: { ".flan": @flanCode, ".fval1": @fval1, ".json": @json } }
```

* **`@fval1`**: the file holds one [FVAL1](../formats/fval1/README.md) value.
* **`@json`**: the file holds one [JSON](../formats/json.md) value.

The reason is that a table, a set of messages, or the settings of a program are
often better in a file of their own. Today, such a file is either written as
Flan code, with an `export const`, or read as the program runs, which takes
`fileSystem`. A module is granted nothing, so it can't read one by itself. As a
module, the data would be read and checked before anything runs, and it would be
in a bundle with the rest of the project.

This is not the same as `@flanAst`, which is for a module's
[AST](../flan/imports.md#modules-as-asts). That is written in FVAL1 too, but it
stands for code.

Decided so far: `@fval1` is reserved for this, and is an error for now, which
says that it is not supported yet. `@json` is to mean the same for JSON.

Open:

* **What the module exports.** One form is a single name for the whole value,
  the same for every such module. Another is each key of a `record`, so that
  `import { width } from module:sizes` works as for a module of code, but then
  the value has to be a `record`, whose keys are all identifiers.
* **Whether other formats have a form too,** such as `@jsonc`, for JSON with
  comments, and `@fvj1`.
* **Whether the text of a file can be imported** as a `string`, or its bytes as
  a `blob`.
