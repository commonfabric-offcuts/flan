Flan AST types: from text to nodes
==================================

Each form of the [grammar](../grammar.md#grammar) parses to nodes as follows.
The [desugaring](../desugaring.md) page collects the same transformations by the
methods and intrinsics each form calls. In the shapes written out below,
<code>Call { target: <i>t</i>, name: <i>n</i>, args: <i>a</i> }</code> stands
for the `Call` whose `message` is the [`Message`](./MessageAst.md) <code>{ name:
<i>n</i>, args: <i>a</i> }</code>, as in a call whose shape is known as written.
A call written <code><i>t</i>.<i>n</i>(<i>a</i>)</code> stands for the same.

* A program parses to a `Program`: its imports (below), and its body. A program
  `flan` runs has a `Block` as its body, made as a block's are (below), and with
  `flan --eval`, a lone expression statement (with no `;` after it and no `=>`)
  is the body itself. A top-level program's body is a `Function` (next). A
  [module](../imports.md#modules) parses to a `Program` whose
  body is a `Block`, as a program `flan` runs, and whose `exports` are the names
  its `export`s define, in order; the word `export` itself leaves no trace. The
  `Program`'s span covers its imports and its body; the body's covers its
  statements alone. The source's path, if it has one, is in the `Program`'s span
  alone, and the nodes inside it inherit it.
* The [declaration of a program's
  project](../imports.md#declaring-a-project), <code>project { suffixes:
  <i>record</i> }</code>, is not a node: its record, as a value, is the
  `project` of the `Program`, whose span covers the declaration too.
* An [export of a module](../imports.md#exporting-a-module), `export module
  foo`, parses to a [`ModuleExport`](./ModuleExportAst.md), one of the
  `moduleExports` of the `Program`, whose span covers it too.
* The word [`unused`](../declarations.md#unused-bindings) is not a node: it
  is the `unused` of the definition it marks (a `VarDef`, a function
  statement's `Function`, a class statement's `Class`, a class's variable's
  `ClassVar` or helper function's `Function`, or an argument's `Arg`, a
  catch name's included).
* A [doc comment](../doc-comments.md#doc-comments) is not a node: its text is
  the `doc` of what it documents (the `Program` for the file's, the `VarDef` or
  function statement's `Function`, the `Class`, or a class's instance or
  static variable's `ClassVar` or constructor's, method's, static method's,
  helper function's, or static helper function's `Function`), and the text of
  each entry of a function's
  [`* args:`](../doc-comments.md#arguments-and-result) the `doc` of its
  argument's `Arg`, and the text of its `* returns:` the function's
  `resultDoc`, without the section in its `doc`. The text is kept only when
  the parse is asked to keep it; otherwise it is left out.
* A [top-level program](../programs.md#top-level-programs)'s body is a
  `Function` with no `id`, whose `args` are the `required` argument
  `emit result`, the function it emits its results with, and, when it runs
  against a value (`fvi`'s `it`), a `required` argument of that value's name;
  and whose `expr` is the `Block` of its statements, made as a block's are
  (below), but with each expression statement _expr_ made the call of the emit
  function with the optional argument <code>?<i>expr</i></code>: a `Call` of
  `op ()` on the `VarRef` of `emit result` whose message is made at run time,
  with the positional arguments <code>f(?<i>expr</i>)</code> gives (see optional
  arguments, below), so that a statement which produces `void` emits nothing.
  Each node made for a statement has the statement's span; the `Function` and
  its `Block` have the span of the statements. When the program refers to `exit`
  free (and imports no `exit`), the `Block` begins with the top-level form's
  [`exit`](../programs.md#top-level-programs): a `VarDef` of `exit`, with no
  span, whose `expr` is the `Call` of `get exit` on the `VarRef` of
  `intrinsics`. If the `Block` has a definition of `exit` of its own, among its
  `vars` or `funcs`, it is instead the one statement of another `Block`, with
  the same span, whose `vars` are just the prelude's `VarDef`. An expression
  parsed by itself, not as a statement, is that expression's node.
* A program's [imports](../imports.md#imports) are its `Program`'s
  `imports`, in order, each an `Import`: <code>import { <i>name</i>, <i>key</i>:
  <i>name</i> } from <i>scheme</i>:<i>path</i></code> gives one whose `source`
  is the string <code>"<i>scheme</i>:<i>path</i>"</code> and whose `bindings`
  are <code>{ key: @<i>name</i>, id: @<i>name</i> }</code> and <code>{ key:
  @<i>key</i>, id: @<i>name</i> }</code>. Its span covers it from `import`
  through its source. A namespace import, <code>import <i>namespace</i> from
  <i>scheme</i>:<i>path</i></code>, gives one whose `namespace` is
  <code>@<i>namespace</i></code>, and whose `bindings` are, in order of the
  first reference to each, <code>{ key: @<i>name</i>, id:
  @"<i>namespace</i>.<i>name</i>" }</code> for each name the program refers to
  as <code><i>namespace</i>.<i>name</i></code>, each such reference parsing to
  the `VarRef` of <code><i>namespace</i>.<i>name</i></code> (spanning the
  reference). Where something else has that name, the binding has [another
  one](./ImportAst.md). A program's prelude imports, the [universal
  prelude's](../imports.md#the-universal-prelude) and then a
  command-line program's [command-line
  prelude's](../imports.md#the-command-line-prelude), or the one which
  [`flanCode.parse()`](../../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan)
  is given, are the first of the `imports`: those of them the program refers to.
  They have no span, except that those of a `prelude` which `flanCode.parse()`
  is given have spans in its own text, whose `path` is `"(prelude)"`. Reading a
  `Program` from data supplies the universal prelude's imports its body uses
  free and its own imports do not declare, and a declaration at its top of one
  of the names an import binds (its own or the universal prelude's) is an error,
  as in text.
* A block is a `Block` whose `vars` are its leading `const` and `let`
  declarations, whose `funcs` are the function and class statements right
  after those, whose `statements` are the statements after those (expressions
  and assignments), and whose `result` is its `=>` statement's expression.
  A declaration after a statement, or a `const` or `let` after a function
  statement, begins a `Block` nested in it, which has all the rest (that
  declaration onward, and the `=>` statement's expression as its own
  `result`), and so on. If the block has a `=>` statement, the nested `Block` is
  the outer one's `result`, and the outer one has `resultOpt` if the `=>` was
  written with a `?`. If the block has none, the nested `Block` is the outer
  one's last statement, so that the AST has no `result` which the text does not
  state. Each nested `Block`'s span runs from its first definition to the end of
  the outer one's. The nesting gives each definition the scope it has in the
  text: a `const` or `let` is in scope from the next statement on, and a run of
  adjacent function statements for the whole run and what follows it. So
  `{ const a = 1; f(a); fn g() => a; => g() }` is:

  ```json5
  Block { vars: [VarDef @a ...], statements: [<f(a)>], result:
    Block { funcs: [Function @g ...], statements: [], result: <g()> } }
  ```

  and `{ const a = 1; f(a); fn g() => a; g() }` is:

  ```json5
  Block { vars: [VarDef @a ...], statements: [<f(a)>,
    Block { funcs: [Function @g ...], statements: [<g()>] }] }
  ```

  A program that `flan` runs is a `Block` too, whose text has no braces.
* <code>const <i>name</i> = <i>expression</i></code> is a `VarDef`, and
  <code>let <i>name</i> = <i>expression</i></code> one with `mutable`; either
  may carry <code>:: <i>guard</i></code> after the name, the name _guard_
  becoming the `VarDef`'s `guard`, a `VarRef` which covers only that name. A `?`
  gives it `opt`, whether it is before the name, with no guard, or before the
  guard. <code>let ?<i>name</i></code> or <code>let <i>name</i> ::
  ?<i>guard</i></code> alone is a mutable, optional `VarDef` whose `expr`
  is the empty `Block` (what `void` is).
  <code><i>name</i> = <i>expression</i></code> is a `VarSet`, and
  <code><i>name</i> = ?<i>operand</i></code> one with `opt`.
* <code>fn <i>name</i>(<i>args</i>) <i>block</i></code> (with an optional
  <code>:: <i>name</i></code>, <code>:: ?<i>name</i></code>, or `:: void` before
  the body) is a `Function`, its `id` the name if there is one, its `args` the
  declared arguments in order (`?`, before the name or the guard, marking the
  `opt` ones, `...` the `rest` one, and the name after `::` as the `Arg`'s
  `guard`, a `VarRef` which covers only that name), its
  `resultGuard` the result guard's `VarRef`, `OptionalGuard` (whose `guard` is
  the `VarRef`, and whose span begins at the `?`), or `VoidGuard` if there is
  one, and its `expr` the block; with <code>=> <i>expression</i></code> in place
  of the block (not allowed with `:: void`), its `expr` is the expression. If
  the body uses `return` (not counting the bodies of
  functions inside it), the `expr` is instead a `Block` whose `breakerName` is
  `break return`, with no statements, and whose `result` is the block or
  expression; `return` and <code>return
  <i>expression</i></code> are `Call`s of `break` on the `VarRef` of `break
  return`, with no argument or with the expression as its one argument. A body
  which does not use `return` has no such `Block`. A function statement is the
  same `Function`, in a `Block`'s `funcs`.
* <code>class <i>name</i> { ... }</code> is a `Class`, in a `Block`'s `funcs` as
  a function statement is. Where an operand is expected, and for a class with no
  name, it is in expression position, as a function expression is (with no
  `id` for an anonymous class). Its members give its fields, each in order:
  * `final` is for `final class`.
  * `superclass` is the expression after `extends`, or, with no `extends`, a
    `VarRef` of `Object` (with no span).
  * `instanceVars` has its `const` and `let` members, and a slot (with
    `memberClass`) for each of its `class` members. The name after a `::` gives
    `guard`, a `VarRef`, and a `?`, before the name or the guard, gives `opt`.
  * `instanceMethods` has the `Function`s of its `public` members, each made as
    <code>fn <i>name</i>(...)</code>'s is, but with a `name` in place of the
    `id`, and `instanceFuncs` those of its `fn` members.
  * `staticVars`, `staticMethods`, and `staticFuncs` have the same for its
    members with `static`.

  Initializers are sugar for assignments in the constructor of their side, and
  every class has both constructors.

  Its `instanceConstructor` is a `Function` with no `id` or `name`. That of
  <code>constructor(<i>args</i>) <i>block</i></code> is made as
  <code>fn(<i>args</i>) <i>block</i></code>'s is, except in these cases:
  * If _block_ calls no `super(...)`, the `expr` is a `Block` whose one
    statement is `super()`, a `SuperConstruct` whose `args` is an empty array
    `Literal`, and whose `result` is _block_.
  * If some instance variables have initializers, or the class has member
    classes, the `expr` is a `Block` whose `statements` are a `VarSet` of each
    of them, in the order of the text (with `opt` for a variable which may hold
    `void`). For a member class, that assigns the `Class` to its slot. The
    `result` of this `Block` is the `expr` made as above.
  * An argument named like an instance variable is renamed, and that `Block`'s
    `statements` begin with a `VarSet` of the variable, from a `VarRef` of the
    new name (with `opt` for an optional argument), in the order of the argument
    declarations. A keyword argument keeps its keyword, as `key`, and an
    argument with a guard keeps its `guard`.
  * With no `constructor`, the `args` are a rest argument and a keyword rest
    argument. The `expr` (after the initializers' `VarSet`s, as above) is a
    `Block` whose one statement is the `SuperConstruct` with references to those
    as its `args` and `keywords`. So it passes all of `new`'s arguments to
    `super(...)`.
  * If _block_ uses `return`, then in all of these its place is taken by the
    `Block` which the `return`s end, with _block_ as its `result`, as in any
    function's `expr`.

  The parser makes up the names of these arguments, and of a renamed one:
  `new args`, `new keywords`, and <code>arg <i>name</i></code>. Each has a space
  in it, so only `#ident(...)` can write it; where the text writes one that way,
  the made-up name is the same followed by a space and the first number from 2
  which the text does not write (`new args 2`), so that none hides or is hidden
  by a name of the text.

  Its `staticConstructor` is a `Function` with no `id`, `name`, or `args`, whose
  `expr` is a `Block`. The `statements` of that are a `VarSet` of each static
  variable with an initializer (with `opt` for one which may hold `void`) and
  each static member class, in the order of the text. Its `result` is the
  class's static block, <code>static { <i>statements</i> }</code>, if the class
  has one, with `resultOpt` set. (If the static block uses `return`, it is
  inside the `Block` which the `return`s end, as a function's body is.) That is
  so even when `statements` is empty, so that the static initializers and the
  static block stay distinct. The `Block` is empty if there are neither.

  `this` is a `VarRef` of `class this`. A class-side reference,
  <code>class.<i>name</i></code> or <code>class.<i>name</i>(<i>args</i>)</code>,
  is a getter call or a method call, as <code><i>x</i>.<i>name</i></code> or
  <code><i>x</i>.<i>name</i>(<i>args</i>)</code> is, with a `VarRef` of
  `class class` (spanning the word) in place of _x_. Once the class's body is
  complete, one which reaches its static state (by `class`, or by the class's
  name) is a `StaticRef`, or the `Call` of `op ()` on one, as above.

  <code>super(<i>args</i>)</code> is a `SuperConstruct` (spanning from the
  word), whose `args` and `keywords` are the expressions which a call of the
  same arguments would have if its message were made at run time (see
  [`Call`](./CallAst.md#calls-whose-message-is-made-at-run-time)), and
  <code>super.<i>name</i></code> and <code>super.<i>name</i>(<i>args</i>)</code>
  the getter call and method call on a `Super` (spanning the word).
* An `if` is an `If`, its test the parenthesized expression, `then` its
  first block, and `else` its `else` block, or the `If` of an `else if`.
* A `try` is a `Try`, its `body` its first block, its `handler` the
  `catch`'s block, with `catchArg` the name in its parentheses, and its
  `finally` the `finally`'s block. <code>throw <i>x</i></code> is a `Throw`
  whose `problem` is _x_; <code>throw { <i>problem</i>, <i>keyword arguments</i>
  }</code> is one whose `problem` is _problem_ and whose `keywords` is the
  expression a call's keyword arguments are, the record of them (as a call's
  message made at run time has them, below), a `Literal` of an empty record if
  there are none.
* <code>new <i>class</i>(<i>arguments</i>)</code> is the call of the class's
  method `op new` with the arguments, as <code><i>class</i>."op
  new"(<i>arguments</i>)</code> is: a `Call` whose `target` is the class and
  whose message's name is `@"op new"`.
  No node is a construction's own.
* <code>block <i>name</i> { ... }</code> is a `Block` whose `breakerName` is
  <code>break <i>name</i></code>. <code>break <i>name</i></code> and
  <code>break <i>name</i> <i>expression</i></code> are a `Call` of `break` on
  the `VarRef` of <code>break <i>name</i></code>, with no argument or with the
  expression as its one argument; <code>breaker <i>name</i></code> is that
  `VarRef`.
* <code>while (<i>condition</i>) <i>block</i></code> is a `Block` with no
  `result` whose `breakerName` is `break break` and whose one statement is a
  `Loop`, whose `expr` is a `Block` with no `result` whose `breakerName` is
  `break continue` and whose one statement is an `If` with the condition as
  its `test`, the block as `then`, and as `else` a `Call` of `break` on the
  `VarRef` of `break break` with no argument:

  <pre>
  Block { breakerName: @"break break", statements: [Loop { expr:
    Block { breakerName: @"break continue", statements: [
      If { test: <i>condition</i>, then: <i>block</i>,
        else: Call { target: VarRef @"break break", name: @break,
          args: [] } }] }] }
  </pre>

  The `while`'s value is the outer `Block`'s, which only a `break` gives,
  and the value of its block is never used.

  `break`, <code>break <i>expression</i></code>, and `continue` are the `Call`s
  that `break break`, <code>break break <i>expression</i></code>, and
  `break continue` would be, if `break` and `continue` were not reserved:
  `Call`s of `break` on the `VarRef`s of `break break` and `break continue`.
* A value marked with `?` (<code>return ?<i>operand</i></code>, <code>break
  ?<i>operand</i></code>, <code>break <i>name</i> ?<i>operand</i></code>) makes
  the escape a `Call` of `break` whose message is made at run time instead,
  whose arguments are those of an optional argument (the _operand_ as
  <code>f(?<i>operand</i>)</code> gives it): the breaker gets the operand's
  value, or no argument where it produces `void`. A marked result (<code>=>
  ?<i>operand</i></code>) is the operand's node itself, with the block's
  `resultOpt` (or, as a function's body, the function's) `true`; an unmarked one
  leaves it absent (see [producing `void`](../evaluation.md#producing-void)). A
  function with a block has `resultOpt` `true`, and its block determines what it
  produces.
* So every escape is a `Call` of `break` on a `VarRef`, of a name that a
  `Block`'s `breakerName` binds: <code>break <i>name</i></code>, `break break`,
  `break continue`, or `break return`. The `Call` has the span of all of the
  escape, its value included, and the `VarRef` that of just the words which say
  which breaker it is: `break`, `continue`, `return`, or <code>break
  <i>name</i></code>. (The `Call` which ends a `while`, where its test is
  `false`, has no text of its own, and so no span, and neither does its
  `VarRef`.) None of these names is an identifier, so no declaration written
  with an identifier binds one; a `VarDef`, an argument, or a `Function` in a
  `Block`'s `funcs` may still bind one (written with `#ident()`, or given in an
  AST), and then the escapes in its scope call `break` on whatever it binds, as
  any `Call` would.
* `void` as an expression is the empty `Block`: no statements and no
  `result`.
* A variable reference is a `VarRef`.
* A literal with no expression, spread, `delete` entry, or run of holes counted
  by an expression anywhere in it is a `Literal` holding its value, even if it
  is a compound literal. A pickle literal with any of them is a `Call` of the
  intrinsics object's method `pickleFrom`, a `quant` one of `quantFrom`, a
  `#hash[...]` one of `hashFrom`, and a `char` one of `infix as`, as in
  [`Call`](./CallAst.md); and an array or record literal with any of them is the
  calls it desugars to, as [below](#arrays).
* A
  [message](../../../src/flan-system/skeletons/core/base/Message.flan#flan-syntax)
  is never a `Literal`. One whose name is a `memberName` and whose arguments are
  plain is a [`Message`](./MessageAst.md), with the message's span, from its `#`
  through its `)`: `#.m(1, k: x)` is `Message { name: @m, args: [Literal 1],
  keywords: [@k, VarRef x] }`. Any other is a `Call` of the intrinsics object's
  method `message`, with the message's span: its `args` are its name (a
  `Literal` of the `symbol`, or the expression in parentheses), then the node of
  its positional arguments, and then, if it has keyword arguments, the node of
  those, each made from the arguments as a call's message made at run time has
  them (see [calls whose message is made at run
  time](./CallAst.md#calls-whose-message-is-made-at-run-time)), with the
  argument list's span. So `#.m(...xs)` is `intrinsics.message(@m,
  intrinsics."infix as"(xs, intrinsics.Array))`.
* <code><i>target</i>(&#42;<i>message</i>)</code> is a `Call` whose
  `target` is _target_ and whose `message` is _message_'s node, spanning
  from the target through the `)`; a `Message` there has no span of its
  own, so that `t(*#.m(1))` is the same `Call` as `t.m(1)`.
* An expression in parentheses is that expression's node: parentheses are
  syntax only.
* A [template](../templates.md#templates) is a `Call` of the intrinsics
  object's method `interpolate`, with the template's span, whose `args` are
  a `Literal` of the array of its literal pieces (a `string` before each
  hole, and one after the last, as the text gives them after a multi-line
  template's indentation and final newline are settled), with no span, and
  then the node of each hole's record, with the hole's span (from its `$`
  through its `}`): the node of the record literal
  <code>{ value: <i>expr</i>, name: @<i>directive</i>, keywords: {
  <i>keywords</i> } }</code>, made as a record literal's are
  ([below](#records)), without `name` for a hole with no directive and without
  `keywords` for one with no keyword arguments. `keywords` is the record of the
  hole's keyword arguments, made as a call's are, the record of them as a
  call's message made at run time has where any is written with `?`, `...:`,
  or a computed keyword. A hole written
  <code>&#36;{?<i>operand</i>}</code> has the optional entry <code>value:
  ?<i>operand</i></code>. So `` `a${x}b` `` is:

  ```json5
  Call { target: Intrinsics, name: @interpolate, args: [
    Literal ["a", "b"],
    Call { target: Intrinsics, name: @record,
      args: [Literal @value, VarRef @x] } ] }
  ```
* Each getter call, method call, bracket form, and call, each prefix operator,
  and each comparison, arithmetic, bitwise, and coercion operator, is a `Call`,
  as in [`Call`](./CallAst.md), whose message is a `Message` with its plain
  keyword arguments, if any, as its `keywords`; except that a method call or a
  call with an argument written with `...` or `?`, or with a keyword argument
  written with `?` (`k: ?e`, `:?k`), a computed keyword (`(k): e`), or a keyword
  spread (`...: e`), has a message made at run time, as in [calls whose message
  is made at run time](./CallAst.md#calls-whose-message-is-made-at-run-time). A
  bracket form's `Call` names `op []`, wherever the form stands. A slice form's
  `Call` names `op [..]` (`..`) or `op [..!]` (`..!`), with the start and the
  end as its `args`, the start alone where no end is written, and a `Literal` of
  `0` with no span where no start is written.
* `a?` is `Call { target: IsVoid { expr: a }, name: @"op !", args: [] }`,
  the `Call` and the `IsVoid` each with the span of the whole `a?`.
* `a && b` is `If { test: a, then: If { test: b, then: true, else: false },
  else: false }`, and `a || b` is `If { test: a, then: true, else: If {
  test: b, then: true, else: false } }`, the `true`s and `false`s being
  `Literal`s: so both operands must be `boolean`s, and `b` is evaluated only
  if it decides the result. Each `If` has the span of the operator's whole
  expression.
* `c ? a : b` is `If { test: c, then: a, else: b }`, with the span of the
  whole conditional.
* `a ?? b ?? c` is a `VoidWrangler` of the operands.
* <code><i>expression</i> :: <i>name</i></code> is a
  [`GuardCheck`](./GuardCheckAst.md) of the expression, whose `guard` is a
  `VarRef` which covers only the name, or with a `?` before the name, an
  `OptionalGuard`, as a result guard is.

## Arrays

An array literal with an expression, a spread, a run of holes counted by
an expression, or an indexed entry in it is method calls: of the intrinsics
object's methods `array` and `emptyArray`, and of arrays' methods [`concat`,
`with`, and
`without`](../../../src/flan-system/skeletons/core/base/Array.flan#methods).
Its items fall into pieces, each standing for a stretch of the literal's text,
which is as long as it can be. A piece of one of these kinds makes an array:

| Stretch                                             | Array                                          |
|:----------------------------------------------------|:-----------------------------------------------|
| elements, `e1, e2`                                  | `intrinsics.array(e1, e2)`, or, if they are all literals, a `Literal` of the array of them |
| runs of holes counted by a number                   | a `Literal` of the array of them               |
| a run of holes counted by an expression, `hole * e` | `intrinsics.emptyArray(e)`                     |
| a spread, `...e`                                    | `intrinsics."infix as"(e, intrinsics.Array)`   |
| an optional element, `?e`                           | the `Block` of an [optional argument](./CallAst.md#calls-whose-message-is-made-at-run-time) of `e` |

And a piece of one of these kinds, each of indexed entries, which come last in a
literal, is a call on the array so far:

| Stretch                                              | Call                                      |
|:-----------------------------------------------------|:------------------------------------------|
| indexed entries with values, `i1: v1, (i2): v2`      | `with(i1, v1, i2, v2)`                    |
| indexed entries of `hole`, `i1: hole, (i2): hole`    | `without(i1, i2)`                         |
| an indexed entry with an optional value, `(i): ?e`   | `with` of the index and the optional value, its message made at run time |

One piece which makes an array, and is neither a spread nor an optional element,
is the literal's node itself. Any other literal is a chain of calls on the empty
array, a `Literal` `[]`, left to right: first, if any of its pieces make arrays,
one `Call` of `concat` with all of those arrays, and then the calls of the
others. So:

| Literal                                      | Is                                      |
|:---------------------------------------------|:----------------------------------------|
| `[1, (x)]`                                   | `intrinsics.array(1, x)`                |
| `[1, (x), ...y, hole * (n), (z)]`            | `[].concat(intrinsics.array(1, x), y, intrinsics.emptyArray(n), intrinsics.array(z))` |
| `[1, 2, ...y]`                               | `[].concat([1, 2], y)`                  |
| `[...y]`                                     | `[].concat(y)`                          |
| `[(x), 0: (a), 3: hole]`                     | `[].concat(intrinsics.array(x)).with(0, a).without(3)` |

written here with `intrinsics` for an `Intrinsics` node, and with `y` for its
spread's conversion.

An `int` literal index is a `Literal`, and a parenthesized one the expression in
its parentheses. An indexed entry with an optional value is a `Call` of `with`
whose arguments are its index and its value as an [optional
argument](./CallAst.md#calls-whose-message-is-made-at-run-time), so `with` of
the index alone, which sets nothing, where the value produces `void`.

A spread's piece is its operand converted to an array by the intrinsics
object's `infix as` (as the [coercion operator](../operators.md#spreads-and-as)
converts), a `Call` of `infix as` with the operand and the class `Array`
(the intrinsics object's getter `Array`, a `Call` of `get Array`),
carrying the operand's span: so `[...y]` is
`[].concat(intrinsics."infix as"(y, intrinsics.Array))`. The conversion is the
syntax's: `concat` itself converts nothing. A spread of a `Literal` array
is the `Literal` itself, which needs no conversion. An optional element is a
spread of an array which holds its operand's value or is empty, as an optional
argument is: so `[a, ?b]` is <code>[].concat(intrinsics.array(a), <i>the
Block</i>)</code>.

The last call (or the one piece) has the literal's span; each call before it in
the chain, the span from the first piece's text through its own last piece's;
the array which a piece makes, the piece's; and the empty array, none. The
pieces are evaluated left to right, which is the order of the text, and `concat`
is called once all of the arrays are made. A literal whose elements in
parentheses are all literals, such as `[(1)]`, is a `Literal` itself.

## Records

A record literal with an expression, a spread, or a `delete` entry in it is
method calls in the same way: of the intrinsics object's method `record`, and of
records' methods [`overlay`, `with`, and
`without`](../../../src/flan-system/skeletons/core/base/Record.flan#methods).
Its entries fall into pieces, each standing for a stretch of the literal's text,
which is as long as it can be. A piece of one of these kinds makes a record:

| Stretch                                      | Record                                         |
|:---------------------------------------------|:-----------------------------------------------|
| entries with values, `k1: v1, (k2): v2`      | `intrinsics.record(@k1, v1, k2, v2)`, or, if every key is a `symbol` literal and every value a literal, a `Literal` of the record of them |
| an optional entry, `k: ?e`                   | `with` of the key and the optional value, its message made at run time, on the empty record |
| a spread, `...e`                             | `intrinsics."infix as"(e, intrinsics.Record)`  |

And a stretch of `delete` entries, `k1: delete, (k2): delete`, is a call on the
record so far, `without(@k1, k2)`.

A key written as a name is a `Literal` of its `symbol`, and a computed key the
expression in its parentheses. One piece which makes a record, and is not a
spread, is the literal's node itself. Any other literal is a chain of calls on
the empty record, a `Literal` `{}`, left to right: a `Call` of `overlay` for
each stretch of pieces which make records, with all of those records, and a
`Call` of `without` for each stretch of `delete` entries. So:

| Literal                                    | Is                                        |
|:-------------------------------------------|:------------------------------------------|
| `{ a: 1, b: (x) }`                         | `intrinsics.record(@a, 1, @b, x)`         |
| `{ a: 1, b: (x), ...r, c: delete }`        | `{}.overlay(intrinsics.record(@a, 1, @b, x), r).without(@c)` |
| `{ ...r, a: 1 }`                           | `{}.overlay(r, { a: 1 })`                 |
| `{ a: delete, ...r }`                      | `{}.without(@a).overlay(r)`               |

with `r` for its spread's conversion, which is as an array spread's is: a `Call`
of the intrinsics object's `infix as` with the operand and the class `Record`
(the intrinsics object's getter `Record`), so `{ ...r }` is
`{}.overlay(intrinsics."infix as"(r, intrinsics.Record))`, and `overlay` itself
converts nothing. A spread of a `Literal` record is the `Literal` itself.
A [keyword spread](../functions.md#keyword-arguments), `...: e`, is converted
the same way. Spans are as for arrays. Each piece wins over the ones
before it, as the literal's entries do: a later entry with a key replaces an
earlier one's value, a `delete` entry removes its key, and a spread's
properties replace those of the same keys before it. A literal whose values
in parentheses are all literals, such as `{ a: (1) }`, is a `Literal`
itself.

An optional entry's arguments are the key and `e` as an [optional
argument](./CallAst.md#calls-whose-message-is-made-at-run-time): <code>with(@k,
<i>the value</i>)</code> where `e` produces a value, and `with(@k)`, the key
alone, where it produces `void`, which records' `with` takes as setting nothing.
So an omitted entry removes nothing: an earlier entry or spread's property of
the same key stays. The key is evaluated before the value, as in any entry,
since the arguments are evaluated in order. So `{ b: ?x }` is a `Call` of `with`
on `{}` to the arguments' expression <code>[].concat([@b], <i>the Block of
x</i>)</code>, the `Block` being an optional argument's, each node of it with
the span of the entry. An array literal's indexed entry with an optional value
is the same, with arrays' `with`, which likewise takes the index alone as
setting nothing.
