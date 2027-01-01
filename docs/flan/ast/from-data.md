Flan AST types: ASTs from data
==============================

A program can be given as its AST: a value, made by a parse in this or
another implementation, written in a format and read back, or built by any
other means. Before it is evaluated, the value is checked against the
[types](./README.md#types) and read as their nodes:

* Every node is a `pickle` of one of their [tags](./README.md#tags), whose payload is a
  `record` (`null` for an `Intrinsics`) with exactly the type's fields: each
  required one, any of the optional ones, and `span`, and no others.
* Each field holds what its type in the shape says, an `array` with no
  holes where that is an array, and a `Function` or a `Class` in a block's
  `funcs` with a `name`. A `Program` stands only at the root.
* An optional field which says "absent, or `true`" (a `VarDef`'s `opt`,
  `mutable`, and `unused`, a `VarSet`'s `opt`, a `Block`'s `resultOpt`, a
  `Function`'s `resultOpt` and `unused`, an `Arg`'s `unused`, a `Class`'s
  `final` and `unused`, and a `ClassVar`'s `opt`, `mutable`, `memberClass`,
  and `unused`) is absent or `true`, never `false`; and one which is "not
  present if there are none" (a program's `imports`, `moduleExports`, and
  `exports`, a block's `vars` and `funcs`, a `Message`'s `keywords`, a namespace
  import's `bindings`, a `Class`'s `instanceVars`, `instanceMethods`,
  `instanceFuncs`, `staticVars`, `staticMethods`, and `staticFuncs`) is absent
  or non-empty. So a valid AST has one way to be written, the way a parse writes
  it.
* The rules which span fields hold: no name defined twice in a block's
  `vars` and `funcs`, nor in a program's `imports` (a namespace's name
  among them); a `Program`'s `project` a record of the form which its text would
  have to have (see [declaring a project](../imports.md#declaring-a-project)),
  and not present if it has `exports`; no two of its `moduleExports` with one
  `name`, and each `name` an identifier; an `Import`'s `source` of the form
  <code><i>scheme</i>:<i>path</i></code>, and its `bindings` with no `name`
  twice, and at least one unless it has a `namespace`; no reference, in a
  `Program`'s `body`, to one of its namespace imports' names, which are not
  values (``At `body`: Cannot use namespace `<name>` as a value; ...``); a
  function's arguments in their order, no name or keyword twice, and a
  placeholder (an `Arg` with no `name`) with no `doc`; a `ClassVar` with
  `memberClass: true` having no `guard`; a `Function` whose `resultGuard` is a
  `VoidGuard` having `resultOpt: true`, a `Block` body with no `result` (either
  directly or inside its `break return` wrapper block), and no unshadowed use of
  `break return` other than a bare `break()` with no arguments; a `Try`'s
  `handler` or `finally`, and its `catchArg` (a `@required` `Arg` with a `name`
  and no `doc`) only with a `handler`; a `Message`'s `keywords` in pairs, no
  keyword twice; a `Program`'s `exports` each a `const`, function, or class its
  `body` defines at its top level, none twice (``At `exports[0]`: Cannot export
  `<name>`: it is not defined at the program's top level.``, or ``it is a `let`,
  which cannot be exported``, or `it is an optional declaration, which cannot be
  exported`, or `it is exported twice`), and then no `result` at the
  `body`'s top level (``At the root: A `Program` with `exports` has no
  result at its top level.``); a `VoidWrangler`'s two or more operands; and no `object` or `iota` in a `Literal`'s value, at any depth,
  since those have identity and are never data written as itself. A literal's
  value is otherwise not looked into: an AST held in one is data.
* A span, where there is one, is a [`Span`](./spans.md), with nothing else
  in it, and with its `start` and `length` in their range.
* Every reference to a loop's breaker (`break break` or `break continue`,
  which a `while` binds) is to one which a `Block` around it binds within
  its own `Function`, as an unnamed `break` or `continue` in text must be
  (see [`while`](../blocks.md#while)): ``At `<path>`: Cannot use `break`
  outside a loop.``, or ``At `<path>`: Cannot use `break` here: no loop
  encloses it in this function.`` where a loop outside the `Function` binds
  it, at the reference. A reference is not to a loop's breaker where a
  declaration, an argument, or an import of the name is nearer. This is checked
  once the tree has passed the rules above.
* Every stated result is used, as for a program's text (see
  [blocks](../blocks.md#blocks)): it is an error if a `Block`'s `result`, or a
  `Call` of `break` on the `VarRef` of a breaker with an argument (or whose
  message is made at run time, and so may have one), gives the value of a
  `Block` or an `If` whose value is discarded. A value is discarded where it is
  an element of a `Block`'s `statements`, or a `Loop`'s `expr`, and so are the
  values of an `If`'s `then` and `else` where the `If`'s is. A breaker's
  `VarRef` refers to the innermost `Block` around it whose `breakerName` is that
  name, through any `Function`s between them, unless a declaration, an argument,
  or an import of the name is nearer. This is checked after the references to
  loops' breakers, and the first such result found, depth first, is the error,
  at the innermost `result` where that `result` is a `Block` with a `result` of
  its own (as a nested block is). If the result is in an `If` which is the last
  statement of a `Function`'s body, the message suggests a `return`, as for a
  program's text. It does so too for an `If` which is the last statement of a
  `Block` with no `breakerName` which is itself that last statement (as a nested
  block can be).
* The rules of [classes](../classes.md) hold of each `Class`: what its
  constructor and its static constructor assign and when (including how
  [`ClassVar`](./ClassVarAst.md) `guard`s pair with the initializer phase and
  body of `instanceConstructor` and `staticConstructor`, see
  [`Class`](./ClassAst.md)), what its
  static code and the rest of its code name of
  each other's, and its methods',
  static methods', and helper functions' names, each broken one an error
  with the
  message the parse of a class's text gives (``At `body.funcs[0]`:
  Instance variable `x` is not assigned on every path through the
  constructor.``). This is checked after the stated results.
* Every binding is read, or marked `unused` and not read, as for a
  program's text (see [unused bindings](../declarations.md#unused-bindings)),
  the first which is not an error at its definition's path (``At
  `body.vars[0]`: Unused variable `x`: use it, or mark it `unused`.``, or
  ``Cannot mark `x` unused: it is used.``); and a mark only on what has a
  name to mark (an `unused` on a `Function`, `Class`, or `Arg` with no
  `name` is
  ``Expected no such field (only a name is marked unused)``). This is checked
  last, after the rules of
  classes.

Some of these rules depend on the method which a `Call` calls: on whether it is
a `break`, say. That is known only where the `Call`'s `message` is a
[`Message`](./MessageAst.md) node, or is a call of `.message()` with a `Literal`
for the name (see [calls whose message is made at run
time](./CallAst.md#calls-whose-message-is-made-at-run-time)). Any other
expression is one whose value is not known before the program runs, and so is a
`Literal`, even one whose value is a `message`: the rules do not look into it.
So with the `message` `Literal { value: #.break(1) }`, a `Call` on a breaker's
`VarRef` is not taken to give a value, nor to end the block which it is in. It
does both as the program runs. No text is parsed to such a `Call`.

The nodes are checked depth first, each node's fields in the order its type's
page lists them, and the first problem is a
[Flan AST error](../errors.md#flan-ast-errors), whose message says where in
the tree it is. A value which passes is read as nodes equal to it: an AST
written in a format and read back is the AST it was, spans included, and is
evaluated as the parse it came from would be. A `Program` with a `project` is
an error wherever a program's text with a declaration of one would be
(``At `project`: Cannot declare a project in a program read from stdin: ...``),
and so is one with `moduleExports` where an `export module` would be. For a
program to run, the root must be a `Program` (a bare `Block`, say, is the error
``At the root: Expected a `Program`; got a `Block`.``); `flan`
[runs](../../tools/flan.md#running-an-ast) a file of FVAL1 text which begins
`fval1:` this way.

A runtime error of a program given as an AST is located by its spans, which
point into the source it was parsed from, if any. A host without that source
gives the location as the span's
<code><i>path</i>@<i>start</i>+<i>length</i></code> (see [runtime
errors](../errors.md#runtime-errors)).
