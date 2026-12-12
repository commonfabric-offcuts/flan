Flan AST types
==============

Parsing a Flan program or expression produces an **abstract syntax tree**
(AST): a tree of nodes, each of which says what one piece of the text is, and
holds the nodes of the pieces inside it. Every node is a value of the
[data model](../data-model/README.md): a
[`pickle`](../data-model/pickle.md) whose tag names the node's type and
whose payload is a `record` of the node's fields, each field's name a key (a
`symbol`, as every record key is). A node does nothing; it is
data, and it is the same data whichever implementation parsed the text. Each
implementation evaluates a program by turning its AST into whatever form of
its own suits evaluation.

An AST is the program's **desugared** form: a minimal set of node types which
says what the program means, not how it was written. Every form which applies
to a value (a getter call, a method call, a bracket form, a call, and a
prefix, comparison, arithmetic, bitwise, or coercion operator) is the one
`Call` node
it is defined as; `&&`, `||`, and `?:` are `If`s; and parentheses leave no
node at all. Two texts which mean the same, such as `a.x` and
`a."get x"()`, parse to the same nodes; what tells them apart is only where
they are, in their [spans](#spans).

Being values, nodes are equal by the data model's rules, can be written in
any format that carries their tags, and read back as the same values. A
program gets the AST of Flan text as a value by reading the text with the
[data format](../runtime/data-formats.md#reading-flan-code) `flanCode`, as
`fvi` does with `--read-format=flan-code`.

## Tags

The tag of each type is <code>core.flan.ast.<i>name</i>@1</code>, in the
[`core.` namespace](../data-model/pickle.md#the-core-namespace), which is
the system's. The `@1` is the version of the type's definition on this page.
These are type tags like any other, so [FVAL1](../formats/fval1/README.md) and
[FVJ1](../formats/fvj1.md) carry them; nothing reads a node specially because
of its tag, apart from the evaluation of a parsed program, and the reading of
a value as a program's AST ([below](#asts-from-data)).

## Spans

Every node may have a field `span`, which says where in its source the text of
the node is. It is a record of up to three fields, each of which may be left
out:

```
{ path? :: String, start? :: Int, length? :: Int }
```

* `path`: the source's path as it was used when the source was
  read, or, for a program with no file, the name that its syntax errors give
  it (for `fvi`, `program`).
* `start`: the node's first character, counted in code points from
  the start of the source, starting at `0`.
* `length`: the number of code points the node's text takes.

A span with `start` and `length` locates the node's text exactly; one with
`start` alone, its first character; and one with `path` alone, just its
source. A span with `length` but no `start` says nothing useful and is best not
written, though nothing rejects it.

A node whose span has no `path`, or which has no span, takes its path from
the nearest node enclosing it whose span has one: the path is **inherited**.
So a tree from one source needs the path at its root alone, which is how a
parse gives it. A node's span may also give a `path` which another one
encloses, the same or not; nothing requires that a path be written only where
it differs from the inherited one. Inheritance stops at a [literal](#literal):
an AST held as a literal's value is data, not part of the tree around it, and
its spans are its own.

The text a span covers is the node's own, from its first token through its
last, with no whitespace before or after it. A `Call` covers all of its text:
its target and what is applied to it (`a.b[1]`, not just `[1]`), and for an
operator, the operator and its operands (all of `a == b`, and all of `!a`).
An `Intrinsics` node, which has no text of its own, has no span. An
expression in parentheses is its inner expression's node, whose span is the
inner text, without the parentheses; a `Call` applied to it starts at its
`(`. A [declaration](#vardef) starts at the word `const` or `let`, and an
[assignment](#varset) at its variable's name. The `Call` a
pickle literal is covers the whole pickle, and so does the outermost
`Call` an array or record literal is; each node the literal desugars to
covers the stretch of the literal's text it stands for (see
[below](#arrays)), and a record's literal key covers the key.

A span is optional, and so is each of its fields. Parsing gives every node a
span with `start` and `length` (but for a node with no text of its own: an
`Intrinsics` node, and the call of `array` or `record` with no arguments that an
array or record literal starting with a spread or a `delete` entry starts from),
and gives the root the source's path, if it has one. Two ASTs that differ only
in their spans, or only in where their paths are written, are different values;
to compare the trees alone, compare them with every span taken out.

No node holds its source text. A span stands in for it: a
[runtime error](./errors.md#runtime-errors) carries the span of the
innermost node with one that was being evaluated when it arose, with the path
it inherits, and whoever has the source finds the text there.

## Types

Each type's payload has exactly the fields listed, and `span` if the node has
one. Each type's entry starts with its **shape**: the node written as a pickle
literal with each field given its type, as `field :: Type`, `?` after the name
of a field which may be left out, and <code>[...<i>Type</i>]</code> for an
array of <i>Type</i>s.
`Any` in a shape stands for a node (and, in a `Literal`, for any value); which
nodes a field may hold is in the field's description. The `span` field, which
every node may have, is left out of the shapes. An **expression** is an `Apply`,
a `Block`, a `Call`, a `Function`, an `If`, an `Intrinsics`, an `Iota`, an
`IsVoid`, a `Literal`, a `Loop`, a `Throw`, a `Try`, a `VarRef`, or a
`VoidWrangler`: a node
which evaluates to a value (or, for some, to `void`, and for a `Throw`, to
nothing). A `Class` is one too where an expression stands, and is a class
statement among a block's `funcs`. A `StaticRef`, a `Super`, and a
`SuperConstruct` are expressions too,
which stand only in a class's code, where the rules of
[classes](./classes.md) let them (see [`Class`](#class): a `Super` only as the
`target` of a `Call` or an `Apply`, and a `SuperConstruct` only as a statement
of an `instanceConstructor`). The others are a `VarDef` and a `VarSet`, each of
which stands only in a block; an `Import`, which stands only in a `Program`; and a `Program`, which
stands only at the root of a tree.

### Apply

```
#core.flan.ast.Apply@1 {
  target :: Any, name :: Symbol, args :: Any, keywords? :: Any
}
```

`core.flan.ast.Apply@1`: a call of a method of a value, with its positional
arguments given as one array, and its keyword arguments, if any, as one
record.

* `target`: an expression, whose value's method is called.
* `name`: the method's name.
* `args`: an expression, whose value is the positional arguments: an
  `array` with no holes, whose elements are the arguments, in order.
* `keywords`: an expression, whose value is the keyword
  arguments: a `record`, each of whose keys is a keyword, with its value.

A method call or a call whose shape is decided only as it runs is an
`Apply`: one with an [argument spread](./expressions.md#expressions) or an
optional argument among its positional arguments, or with an optional or
computed [keyword argument](./functions.md#keyword-arguments) (`k: ?e`,
`:?k`, `(k): e`); its
`name` is the one its form is defined as calling (as for a [`Call`](#call)).
A call whose shape is known as written, plain keyword arguments included,
is a `Call`. Its `args` is the spread's conversion,
`intrinsics."infix as"(e, intrinsics.Array)` (see [Arrays](#arrays)), if the
arguments are just one spread, `...e`, and otherwise the node an
[array literal](#arrays) of the same items is, with the argument list's span,
from its `(` through its `)`:

| Form                | `name`      | `args`                                   |
|:--------------------|:------------|:-----------------------------------------|
| `f(...xs)`          | `@"op ()"`  | `xs`                                     |
| `t.m(...xs)`        | `@m`        | `xs`                                     |
| `t.m(a, ...xs, 2)`  | `@m`        | `intrinsics.array(a).concat(xs, [2])`    |
| `t.m(1, ...xs, b)`  | `@m`        | `[1].concat(xs).append(b)`               |

An [optional argument](./expressions.md#expressions), `?` and an operand, is,
as an item, the spread of an array of the operand's value, or of no
elements, which is a `Block` that binds the operand's value with an
optional [`VarDef`](#vardef) of the name `opt value` (or, if the text
writes that name as `#ident("opt value")`, `opt value 2`, and so on, as for
the names below) and produces, by an `If` on an `IsVoid` of it, an
empty array or an array of it. So `f(a, ?b)` is `f` with `args`
`intrinsics.array(a).concat(Block { statements: [VarDef { name:
@"opt value", expr: b, opt: true }], result: If { test: IsVoid {
expr: VarRef @"opt value" }, then: [], else: intrinsics.array(VarRef
@"opt value") } })`, each node of the `Block` with the span of `?b`.
The operand is evaluated once. An optional array element is the same
spread (see [Arrays](#arrays)).

An `Apply`'s keyword arguments, if the call has any, are its `keywords`,
the node a [record literal](#records) of the same entries is (an optional
keyword argument being an optional entry, a computed keyword argument, `(k):
e`, an entry of a computed key, and a keyword spread, `...: e`, a spread),
with the argument list's span. A
call with keyword arguments and no positional ones has an `args` of the
`Literal` empty array. So `f(1, k: x, j: ?y)` is `f` with `args` `Literal
[1]` and `keywords` `intrinsics.record(@k, x)` with `with(@j, ?y)` applied,
as `{ k: x, j: ?y }` is, and `f(...: r, k: x)` has the `keywords` of
`{ ...r, k: x }`.

The target is evaluated, then `args`, then `keywords`, then the method is
looked up and its argument count checked against the array's length, as
for a `Call`, and the keywords checked against those it takes. An `args`
whose value is not an `array`, or has a hole, is a runtime error, located
at `args`, as is a `keywords` whose value is not a `record`, located at
`keywords`, and an error about one of the arguments which the method
reports. An empty `keywords` record is as none. For a function, `Apply`
with `name` `@"op ()"` is a call with spread arguments: `f(...xs)` calls
`f` with the elements of `xs`.

### Block

```
#core.flan.ast.Block@1 {
  breaker? :: Symbol, vars? :: [...Any], funcs? :: [...Any],
  statements :: [...Any], result? :: Any
}
```

`core.flan.ast.Block@1`: a [block](./blocks.md#blocks), an expression made of
definitions and statements, evaluated in a scope of its own, which produces
its result's value, or `void` if it has none. The body of a program that
`flan` runs is one, without its braces (see [`Program`](#program)).

A block states its bindings up front, in sections evaluated before its
statements: first its `vars`, in order, each seeing only those before it;
then its `funcs`, made all together, each closing over the block's scope
with all of the block's names bound, so that each can call any of them,
itself included (`letrec`). Then its statements are evaluated in order, and
then its result, with all of the block's names bound. Making a function from
a `Function` in `funcs` is what evaluating that `Function` would do, but for
its name, which is bound in the block (not only in the function's own
expression).

A block may have a **breaker**, as a
[<code>block <i>name</i> { ... }</code>](./blocks.md#named-blocks-and-break)
does: then evaluating it first makes a new breaker (an
[identity-bearing object](../runtime/breaker.md), so it takes the next
`iota` sequence number), bound under the `breaker` name in the block's
scope (its definitions, its statements, and its result). If the breaker's
method `break` is called while the block is being evaluated, the block
produces at once what that call gives it, a value or `void`; otherwise it
produces what it otherwise would. A runtime error in the block is not
caught. A block with no breaker makes none.

* `breaker`: the name the block's breaker is bound to, any name. Not present if
  the block has no breaker. The syntax binds it under the name <code>break
  <i>name</i></code>; the node itself binds whatever name it holds.
* `vars`: `VarDef`s, in order. Not present if there are none.
* `funcs`: `Function`s, each with a `name`, and `Class`es, in order. Not present
  if there are none. No name is bound twice among the `VarDef`s, `Function`s,
  and `Class`es. Making a class from a `Class` here is as making a function from
  a `Function`: each closes over the block's scope with all of its names bound.
* `statements`: expressions and `VarSet`s, in order, possibly none.
* `result`: an expression, the expression of the block's `=>` statement. Not
  present if the block has none.

### Call

```
#core.flan.ast.Call@1 {
  target :: Any, name :: Symbol, args :: [...Any], keywords? :: [...Any]
}
```

`core.flan.ast.Call@1`: a call of a method of a value.

* `target`: an expression, whose value's method is called.
* `name`: the method's name.
* `args`: the positional arguments, in order, each an expression.
* `keywords`: the keyword arguments as pairs, in the order written: each
  keyword, a `symbol`, followed by its expression,
  as [`.with()`](../data-model/record.md#methods) takes its arguments. An
  even number of elements, with no keyword twice. Not present if the call
  has none.

The target is evaluated, then each of `args`, then each expression of
`keywords`, in order; then the method is looked up and called, with the
keywords checked against those it takes. A keyword argument whose
expression produces `void` is a runtime error, located at the expression.

`f(1, k: x, :y)` is `f` with `args` `[Literal 1]` and `keywords` `[@k,
VarRef x, @y, VarRef y]`. A call or method call whose shape is decided only
as it runs, with an argument spread, an optional argument, an optional
keyword argument, a computed keyword argument, or a keyword spread, is an
[`Apply`](#apply) instead.

Each [form](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
which applies to a value is a `Call`, with the name it is defined as calling:

| Form            | `name`             | `args`              |
|:----------------|:-------------------|:--------------------|
| `t.x`           | `@"get x"`         | none                |
| `t[k]`          | `@"op []"`, or `@"op ?[]"` where `void` is accepted | `k` |
| `t[a..b]`, `t[a..!b]` | `@"op [..]"`, `@"op [..!]"` | `a`, `b` |
| `t[a..]`, `t[a..!]` | `@"op [..]"`, `@"op [..!]"` | `a`           |
| `t[..b]`, `t[..!b]` | `@"op [..]"`, `@"op [..!]"` | `0`, `b`      |
| `t(a, b)`       | `@"op ()"`         | `a`, `b`            |
| `new t(a, b)`   | `@"op new"`        | `a`, `b`            |
| `t.m(a, b)`     | `@m`               | `a`, `b`            |
| `!t`, `~t`      | `@"op !"`, `@"op ~"` | none              |
| `+t`, `-t`      | `@"op +"`, `@"op -"` | none              |

A [comparison operator](./operators.md#comparison-operators), `a == b` for
pickle, an [arithmetic operator](./operators.md#arithmetic-operators), `a + b`,
a [bitwise operator](./operators.md#bitwise-operators), `a & b`, the [coercion
operator](./operators.md#the-coercion-operator-as), `x as T`, or the
[instance-test operator](./operators.md#the-instance-test-operator-instanceof),
`x instanceof C`, is the call of the [intrinsics
object](#the-intrinsics-object)'s method for the operator: a `Call` whose
`target` is an `Intrinsics` node, whose `name` is `@"infix "` and then the
operator (`@"infix =="`), and whose `args` are the two operands. A pickle
literal with an expression in it, `#Tag@1(e)` or `#(t) [e]`, is likewise the
call of the intrinsics object's method `pickle`: a `Call` whose `target` is an
`Intrinsics` node, whose `name` is `@pickle`, and whose `args` are the tag and
the payload. An array or record literal with an expression in it is calls too,
as [below](#arrays). A chain of forms nests: in `t.a[1]`, the `Call` of
`@"op []"` has as its `target` the `Call` of `@"get a"`.

### Class

```
#core.flan.ast.Class@1 {
  name? :: Symbol, doc? :: String, final? :: true, superclass :: Any,
  instanceVars? :: [...{
    name :: Symbol, opt? :: true, mutable? :: true, memberClass? :: true,
    doc? :: String }],
  instanceConstructor :: Any, instanceMethods? :: [...Any],
  finalMethods? :: [...Symbol], instanceFuncs? :: [...Any],
  staticVars? :: [...{
    name :: Symbol, opt? :: true, mutable? :: true, memberClass? :: true,
    doc? :: String }],
  staticConstructor :: Any, staticMethods? :: [...Any],
  staticFinalMethods? :: [...Symbol], staticFuncs? :: [...Any]
}
```

`core.flan.ast.Class@1`: a [class](./classes.md). Among a block's `funcs`
(see [`Block`](#block)) it is a class statement, and must have a `name`;
anywhere an expression stands it is a [class
expression](./classes.md#class-expressions), whose `name` is absent for an
anonymous class (whose name is `(anonymous)`). A class expression is
evaluated where it stands, as a `Function` is: its `superclass` in the
environment of the expression, its code in that environment with its name
(`(anonymous)` for an anonymous class) bound to the class, and its static
side made, and its `staticConstructor` called, then; it evaluates to the
class. An anonymous class's `iota`, its metaclass's, and its objects' have
no name. Unlike a function expression, a class's member `Function`s (its
constructors, methods, and helper functions) bind no name of their own in
their `expr`: a method's name is no variable, a helper function's is bound
around the class's code with the other members' names, and a constructor
binds no `(anonymous)`. For a class statement, evaluation makes a new
class (an [identity-bearing object](../runtime/class.md), so it takes the next
`iota` sequence number, named `name`), under the class `superclass`
gives, and its
[metaclass](../runtime/class.md#metaclasses) (taking the number after it,
named `metaclass ` and then `name`), bound under `name` in the block. Once
every definition of the block's `funcs` is bound, the class's parts are
made, one of each class from the topmost one made by a class statement or
expression down to this one (see [class
initialization](./initialization.md#class-initialization)), each by that
class: a scope inside the one that class's code runs in, in which `this` is
bound to this class, each of that class's `staticVars` to a variable of its
own (this class's slot of it), and each of its `staticFuncs` made as a
block's `funcs` are; each of its `staticMethods` made in that scope as a
`Function` would be; and this class's static methods are those of the parts,
each name's from the part of the class nearest this one which defines it.
Once every class of the `funcs` is that far, class by class in the order of
the `funcs`, each part's class's `staticConstructor` is made in that part's
scope and called with no arguments, from the topmost part down. The class's `op
new` makes an object of it: a new object (taking the next `iota` sequence
number, named `name` too); a scope inside the one its objects' code runs in,
in which `this` is bound to the object (and `class` to the class), each
instance variable to a variable
of its own (the object's slot of it), and each helper function made as a
block's `funcs` are, so that they can call each other; each method made in
that scope as a `Function` would be, bound to the object under its name; then
`instanceConstructor` made in that scope and called with `new`'s arguments
(which makes the object's member classes, each a `Class` assigned to its
slot); and the object given.

A class's superclass is what its `superclass` evaluates to when the class
is made, in the block's scope as it is then: the block's `funcs` are made in order, and a `VarRef` of the name of
one not yet made is an error. Its value is `Object` or a class of a `Class`
which is not `final`. In the class's code, `super` is bound to the
superclass. Its objects' methods are
the superclass's objects', and its own, which replace those of the same
name; its static methods likewise, the superclass's bound to the class. A
name in the `finalMethods` (or `staticFinalMethods`) of a class over it is
an error among its `instanceMethods` (or `staticMethods`), found as it is
made. An
object of it is made with a part of each class of a `Class` from the
topmost one down: each part's scope, slots, helper functions, and methods
made as above, by its own class's code. Then the class's
`instanceConstructor` runs. A `SuperConstruct` in it runs the superclass's
`instanceConstructor` on the same object, in the superclass's part, with its
arguments; for `Object`, it takes none and does nothing. Every
`instanceConstructor` makes that call exactly once on every path. A `Call`
or `Apply` on a `Super` calls the superclass's method of its `name` with
`this` unchanged:
one every value has, `this`'s own; otherwise, for an object, the one the
superclass's objects have, in the object's part of the class which defines
it, and for a class, the superclass's static method bound to the class.

* `name`: the class's name.
* `doc`: the text of the class statement's
  [doc comment](./doc-comments.md#doc-comments).
* `final`: `true`, for a class declared `final`; not present otherwise.
* `superclass`: an expression, the superclass: for a class with no
  `extends`, a `VarRef` of `Object`.
* `instanceVars`: the instance variables, in order, each with its `name`;
  `opt`, for one which may hold `void` (`const ?x`, `let ?x`); `mutable`, for
  one declared `let`, which the class's methods and helper functions may
  assign; `memberClass`, for a [member class](./classes.md#member-classes)'s
  slot (neither `opt` nor `mutable`), which `instanceConstructor` assigns the
  member class, a `Class`; and its `doc`, if any. Not present if there are
  none. (A `let ?x` without an initializer has the initializer `void`, an
  empty `Block`, as a local `let ?x` does.)
* `instanceConstructor`: a `Function` with no `name`, the constructor, which
  assigns each of `instanceVars` (an instance variable's initializer is a
  `VarSet` of it there, as is the assignment a parameter named like it makes
  in the text, and a member class's making is a `VarSet` of its slot whose
  `expr` is the `Class`), and calls `super(...)` exactly once on every path.
  No parameter of it, and nothing declared in it, has an instance variable's
  name. What runs as a member class is made (its `superclass`, which may be
  the `VarRef` of a member class made before it and nothing more, and its
  `staticConstructor`) is under the constructor's rules, its own static
  helper functions, `this`, and name included among what it may not use.
  Every class has one.
* `instanceMethods`: `Function`s, each with a `name`, the public methods. Not
  present if there are none.
* `finalMethods`: the names of the `instanceMethods` declared `final`, which
  no class under it may define. Not present if there are none.
* `instanceFuncs`: `Function`s, each with a `name`, the helper functions. Not
  present if there are none.
* `staticVars`: the static variables, in order, each as in `instanceVars`,
  among them (marked `memberClass`) the static member classes' slots. Not
  present if there are none.
* `staticConstructor`: a `Function` with no `name` and no `params`, the
  class's static initialization, which assigns each of `staticVars` (a
  static variable's initializer is a `VarSet` of it there, and a static
  member class's making a `VarSet` of its slot whose `expr` is the `Class`,
  under the same rules as a member class's in `instanceConstructor`). Every
  class has one; its `expr` is an empty `Block` if there is nothing to
  run.
* `staticMethods`: `Function`s, each with a `name`, the static methods. Not
  present if there are none.
* `staticFinalMethods`: the names of the `staticMethods` declared `final`.
  Not present if there are none.
* `staticFuncs`: `Function`s, each with a `name`, the static helper
  functions. Not present if there are none.

A name may appear in only one of `instanceVars`, `instanceFuncs`,
`staticVars`, and `staticFuncs`, and a name in `staticMethods` may not also
be in `staticFuncs`; a duplicate name is an error.

In the code of `instanceConstructor`, `instanceMethods`, and
`instanceFuncs`, these names are bound as described
above: `this`, `class`, the names in `instanceVars`, and the names in
`instanceFuncs`. In the code of `staticConstructor`, `staticMethods`, and
`staticFuncs`, these names are bound: `this`, the names in `staticVars`, and
the names in `staticFuncs`.
A `VarRef` of `class` may appear only as the `target` of a `Call` or an
`Apply`, and only in the first of those (the instance code); inside a class
nested in this one's code, it refers to the nested class. So may a `Super`,
in either, under the rules of [subclasses](./classes.md#subclasses), and
a `SuperConstruct`, as a statement of `instanceConstructor`; inside a class
nested in this one's code, each is the nested class's.

A `Call` or an `Apply` whose `target` is a `VarRef` of `class`, or of the
class's `name` where that refers to this class (no node between declares the
name anew), is a [class-side
reference](./classes.md#class-side-references) to a method of the class
object, called as any call is. A read of the class's private static state is
a [`StaticRef`](#staticref) whose `target` is such a `VarRef`, and a call of
a static helper function is a `Call` (or `Apply`) of `op ()` on one: the
parser writes these where its resolution of the text (see the
[classes](./classes.md#class-side-references) page) reaches the class's
state. A `StaticRef` names a static variable or static helper function of
this class, one no getter of the class object answers to (one of
`staticMethods`, or one every class has, named <code>get
<i>x</i></code>), and stands only in this class's code (or, by its name, a
class's inside it), not by `class` in its static code. The rules of the
[classes](./classes.md) page hold of them as they do of a class statement's
text (see [ASTs from data](#asts-from-data)).

### Function

```
#core.flan.ast.Function@1 {
  name? :: Symbol,
  params :: [...{
    name :: Symbol, kind :: Symbol, key? :: Symbol, doc? :: String
  }],
  expr :: Any, doc? :: String
}
```

`core.flan.ast.Function@1`: a [function](./functions.md#functions) expression,
whose value is a new function (an
[identity-bearing object](../runtime/function.md), so it takes the next
`iota` sequence number, named after `name` if there is one) closing over the
environment the node is evaluated in. A call of the function evaluates
`expr` in a scope inside that environment, in which each parameter is bound
(a `required` one to the positional argument in its place; an `opt`
one to the positional argument in its place if the call gives one, and
otherwise to `void`, so that a `VarRef` of it produces `void`; a `rest` one
to an array of the positional arguments after those; a `keyword` one to
the keyword argument of its `key`; an `optKeyword` one to that if
the call gives it, and otherwise to `void`; and a `keywordRest` one to a
record of the keyword arguments of no `key` among the parameters, empty if
there are none), and so is the function itself, under its `name`, or
`(anonymous)` if it has none (but for a class's member, see
[`Class`](#class), and for a top-level program's function, see
[`Program`](#program), which bind no name of their own); it produces what
`expr` produces, a value or `void`. A call with too few positional arguments, or with too many and
no `rest` parameter, is a runtime error, as is one with a keyword argument
of no `key` among the parameters (with no `keywordRest` parameter), or
without one which a `keyword` parameter takes.

* `name`: the function's name.
* `params`: the parameters, each with `name`, the name the parameter binds;
  `kind`, `@required`, `@opt`, `@rest`, `@keyword`, `@optKeyword`, or
  `@keywordRest`; for `@keyword` and `@optKeyword` only, `key`, the keyword;
  and, optionally, `doc`, the text of the parameter's
  [doc comment](./doc-comments.md#doc-comments). The `required` ones
  come first, then the `opt` ones, then at most one `rest`, then the keyword
  ones in any order, then at most one `keywordRest`; no two with the same
  `name`, and no two with the same `key`.
* `expr`: an expression.
* `doc`: the text of a function statement's
  [doc comment](./doc-comments.md#doc-comments).

### If

```
#core.flan.ast.If@1 { test :: Any, then :: Any, else? :: Any }
```

`core.flan.ast.If@1`: an [`if`](./blocks.md#if), which evaluates its test,
which must produce a `boolean`, and then the branch the test chooses, and
produces what that branch produces; with no `else`, a `false` test produces
`void`. Only the chosen branch is evaluated.

* `test`: an expression.
* `then`: an expression, the branch for a `true` test.
* `else`: an expression, the branch for a `false` test. Not present if the
  `if` has none.

The syntax gives a `Block` as each branch, or an `If` as the `else` (for
`else if`), but either may be any expression.

### Import

```
#core.flan.ast.Import@1 {
  source :: String, namespace? :: Symbol,
  bindings? :: [...{ key :: Symbol, name :: Symbol }]
}
```

`core.flan.ast.Import@1`: an [import](./imports.md#imports), which binds
each of its names, as a `const` would, to the value its source binds the
name's key to. Which sources there are, and what each binds, is up to the
context which prepares the program for evaluation (see
[import sources](../runtime/imports.md)); an `Import` of a source or a key
which is not there is an error when the program is prepared, before anything
is evaluated. It stands only in a [`Program`](#program)'s `imports`.

* `source`: the source, <code><i>scheme</i>:<i>path</i></code>: the
  scheme, an identifier; a `:`; and the path, an identifier or nothing.
* `namespace`: the namespace's name, for a namespace import
  (<code>import <i>namespace</i> from <i>source</i></code>). Not present for an
  import of names.
* `bindings`: each with `key`, the name of the source's binding, and `name`, the
  name it is bound to, which may be any name. No two have the same `name`. There
  is at least one, except in a namespace import, which has the field only if it
  has some.

A namespace import's bindings are its references': for each name of the
source a program refers to as <code><i>namespace</i>.<i>name</i></code>, one
binding, of the name, under the name <code><i>namespace</i>.<i>name</i></code>,
which is what each such reference parses to (a [`VarRef`](#varref) of that
name), however many references there are to it. Nothing binds the namespace's
name itself, which is no value: a `Program` whose body refers to it is an error
(see [ASTs from data](#asts-from-data)). An import of a name the source does not
have is an error when the program is prepared, located, for a namespace
import's binding, at the first reference to it.

### Intrinsics

```
#core.flan.ast.Intrinsics@1(null)
```

`core.flan.ast.Intrinsics@1`, whose payload is `null` (so it has no span):
the [intrinsics object](../runtime/intrinsics.md), the target of the calls
the comparison, arithmetic, bitwise, coercion, and instance-test operators,
templates, spreads, messages, and the pickle, array, and record literals with
an expression in them parse to. See
[below](#the-intrinsics-object).

### Iota

```
#core.flan.ast.Iota@1 {}
```

`core.flan.ast.Iota@1`, which has no fields: an expression which makes a new
[`iota`](../runtime/iota.md), with the next sequence number of the vat it is
evaluated in, as `iota()` does.

### IsVoid

```
#core.flan.ast.IsVoid@1 { expr :: Any }
```

`core.flan.ast.IsVoid@1`: a test of whether an expression produces `void`,
which evaluates `expr`, fully, and produces `true` if it produced
`void`, or `false` if it produced a value, which it discards.

* `expr`: an expression.

There is no syntax for an `IsVoid` alone: the
[`?` operator](./operators.md#the--operator) is a `Call` of `op !` on one, as
[below](#from-text-to-nodes).

### Literal

```
#core.flan.ast.Literal@1 { value :: Any }
```

`core.flan.ast.Literal@1`: a value written as itself.

* `value`: the value, of any type of the data model. It is held as it is:
  nothing reads it as a node, even if it is a pickle whose tag is one of
  these.

Every value that stands in an AST as itself is in a `Literal`. So anywhere
else, a `symbol` or an `array` in a field is never a value of the program, but
plain data: one of the field values described for the node's type, such as a
`Call`'s `name` or its `args`.

### Loop

```
#core.flan.ast.Loop@1 { expr :: Any }
```

`core.flan.ast.Loop@1`: a loop, which evaluates `expr` again and again,
forever, and does nothing with what each evaluation produces. Only an
escape ends it (or a runtime error, which it does not catch), so it is
always inside a block with a breaker; on its own it never produces
anything.

* `expr`: an expression.

There is no syntax for a `Loop` alone: a [`while`](./blocks.md#while) is
made of one, as [below](#from-text-to-nodes).

### Program

```
#core.flan.ast.Program@1 { imports? :: [...Any], body :: Any, doc? :: String }
```

`core.flan.ast.Program@1`: a [program](./programs.md#programs), the root of
the AST a program parses to, and never inside another node. It is not an
expression: nothing evaluates to a program. Its `imports` bind their names
around its `body` (each, as a `const` would, to what its source binds; see
[`Import`](#import)), found once, when the program is prepared for
evaluation, before anything is evaluated; the body is a scope inside
theirs, so a name the body binds hides an import of the same name.

What the body is depends on how the program is run: the
[`Block`](#block) a program `flan` runs is, without its braces (or, for
`flan --eval`, a lone expression); or the [`Function`](#function) a
[top-level program](./programs.md#top-level-programs), as `fvi` runs one, is,
which is called with each value the program runs against (so its imports are
around the function, found once for all of the values). That function binds
its parameters, and no name of its own.

* `imports`: `Import`s, in order. Not present if there are
  none. No name is bound twice among them.
* `body`: an expression.
* `doc`: the text of the file's
  [doc comment](./doc-comments.md#doc-comments).

### StaticRef

```
#core.flan.ast.StaticRef@1 { target :: Any, name :: Symbol }
```

`core.flan.ast.StaticRef@1`: a read of a class's private static state in its
own code, as the parser writes `class.<name>` or `C.<name>` where it reaches
that state rather than a method of the class object: the value of the static
variable, or the static helper function, `name`, of the part (see
[`Class`](#class)) of the class `target` evaluates to: the part of the class
`this` is, in that class's static code; the part of the class of the object
`this` is, in its instance code; and the class's own, in the code of a class
inside it (where `this` is that class's). It stands only in the code of the
class it refers to; which class that is follows the scope (a class inside it
which declares the same name refers to itself).

* `target`: a `VarRef` of `class`, or of the class's name.
* `name`: the static variable's or static helper function's name.

### Super

```
#core.flan.ast.Super@1 {}
```

`core.flan.ast.Super@1`, whose payload has no fields (but `span`): the
target of a call of a superclass's method, `super.<name>` or
`super.<name>(<args>)`: the object (or, in static code, the class) whose
code it is, seen through its class's superclass, so that a `Call` or an
`Apply` on it calls the superclass's method of its `name` with `this`
unchanged. It stands only as the `target` of a `Call` or an `Apply`, in a
class's code (see [`Class`](#class)).

### SuperConstruct

```
#core.flan.ast.SuperConstruct@1 { args :: Any, keywords? :: Any }
```

`core.flan.ast.SuperConstruct@1`: the call of a superclass's construction,
`super(<args>)`, which runs the superclass's `instanceConstructor` on the
object being made, rather than making a new one (as `new` does). It passes
its arguments as an `Apply` passes its own. It stands only as a statement
of a class's `instanceConstructor` (see [`Class`](#class)).

* `args`: an expression, which evaluates to an `array`: the positional
  arguments.
* `keywords`: an expression, which evaluates to a `record`: the keyword
  arguments. Not present if there are none.

### Throw

```
#core.flan.ast.Throw@1 { problem :: Any, keywords? :: Any }
```

`core.flan.ast.Throw@1`: a
[`throw`](./try-and-throw.md#errors-as-values-try-and-throw),
which evaluates its `problem`, then its `keywords`, if any, and throws an
error, never producing a value. With no `keywords`, an `Error` is thrown as
it is, and a pickle as the problem of a new `Error`, its stack captured at
the `throw`; with them (the braced form), the problem must be a pickle, and
the record's `cause` (an `Error`) and `stack` (an `array`) give the new
`Error`'s, any other key being a runtime error.

* `problem`: an expression, the problem, or the error to throw again.
* `keywords`: an expression which produces the `record` of the keyword
  arguments, as an `Apply`'s `keywords` does. Not present for <code>throw
  <i>x</i></code>; present, and an empty record for none, for the braced form.

### Try

```
#core.flan.ast.Try@1 {
  body :: Any, catchName? :: Symbol, handler? :: Any, finally? :: Any
}
```

`core.flan.ast.Try@1`: a
[`try`](./try-and-throw.md#errors-as-values-try-and-throw),
which evaluates its `body` and produces what it produces; if the body throws
an `Error` and there is a `handler`, which evaluates the handler instead,
with the error bound to `catchName`, if there is one, and produces what the
handler produces. The `finally` expression, if there is one, is evaluated on
every way out, and what it produces goes nowhere. Breakers pass through.

* `body`: an expression.
* `catchName`: the name the caught error is bound to in the
  handler. Not present for a `catch` with no name, or with no `handler`.
* `handler`: an expression. Not present if there is no `catch`.
* `finally`: an expression. Not present if there is no `finally`. A `Try`
  has a `handler`, a `finally`, or both.

The syntax gives a `Block` as each part, but each may be any expression.

### VarDef

```
#core.flan.ast.VarDef@1 {
  name :: Symbol, expr :: Any, mutable? :: true, opt? :: true, doc? :: String
}
```

`core.flan.ast.VarDef@1`: a declaration, a
[`const`](./declarations.md#const-declarations) or a
[`let`](./declarations.md#let-declarations-and-assignments).

* `name`: the name declared, which may be any string.
* `expr`: an expression, whose value the name is bound to.
* `mutable`: `true` for a **mutable**
  declaration, a `let`, which binds the name to a new variable holding the
  value, each time it is evaluated: a [`VarSet`](#varset) may later give
  the variable another value, which every reference to the name in its
  scope then produces, a function's included. Without it (a `const`), the
  binding never changes.
* `opt`: `true` for an **optional**
  declaration, where `expr` may produce `void`, which binds the name to
  `void`, as an omitted [optional parameter](./functions.md#functions) is
  bound: a reference to it then produces `void`. Without it, an `expr` which
  produces `void` is a runtime error.
* `doc`: the text of the declaration's
  [doc comment](./doc-comments.md#doc-comments). An optional declaration is
  written
  <code>const ?<i>name</i> = <i>expression</i></code> or <code>let ?<i>name</i>
  = <i>expression</i></code>, and an [optional
  argument](./expressions.md#expressions) desugars to one, as [above](#apply). A
  mutable optional declaration's variable may hold `void`, and may be given it
  by an optional `VarSet`.

### VarRef

```
#core.flan.ast.VarRef@1 { name :: Symbol }
```

`core.flan.ast.VarRef@1`: a variable reference, written as a name or as
<code>#ident("<i>name</i>")</code>.

* `name`: the name referred to, which may be any string.

### VarSet

```
#core.flan.ast.VarSet@1 { name :: Symbol, expr :: Any, opt? :: true }
```

`core.flan.ast.VarSet@1`: an
[assignment](./declarations.md#let-declarations-and-assignments). It is not an
expression: it stands only as a statement of a block, and has no value.

* `name`: the name of the variable assigned, which may be any
  string. It must be bound, where the assignment is evaluated, to the
  variable a mutable `VarDef` makes: a name bound otherwise, or not at all,
  is a [runtime error](./errors.md#runtime-errors). (The parser makes no
  such assignment.)
* `expr`: an expression, whose value the variable is given.
* `opt`: `true` for an **optional**
  assignment, <code><i>name</i> = ?<i>operand</i></code>, where `expr` may
  produce `void`, which the variable is then given; the variable must be one
  declared optional. Without it, an `expr` which produces `void` is a runtime
  error.

A compound assignment, <code><i>name</i> <i>op</i>= <i>expr</i></code>, is a
`VarSet` whose `expr` is the operator's `Call` (as for the operator anywhere),
with a `VarRef` of the name as its first argument and the expression as its
second.

### VoidWrangler

```
#core.flan.ast.VoidWrangler@1 { operands :: [...Any] }
```

`core.flan.ast.VoidWrangler@1`: a
[`void` wrangler](./operators.md#the-void-wrangler), two or more expressions
with `??` between each and the next.

* `operands`: expressions, in order, at least two.

## ASTs from data

A program can be given as its AST: a value, made by a parse in this or
another implementation, written in a format and read back, or built by any
other means. Before it is evaluated, the value is checked against the types
above and read as their nodes:

* Every node is a `pickle` of one of the tags above, whose payload is a
  `record` (`null` for an `Intrinsics`) with exactly the type's fields: each
  required one, any of the optional ones, and `span`, and no others.
* Each field holds what its type says: a `symbol` for a name, an `array`
  (with no holes) of the nodes it lists, a node of a kind which may stand
  there (an expression where an expression must be, a `VarDef` in a block's
  `vars`, a `Function` with a `name` or a `Class` in its `funcs`, an
  `Import` in a program's `imports`), and so on. A `Program` stands only at the root.
* An optional field which says "absent, or `true`" (a `VarDef`'s `opt` and
  `mutable`, a `VarSet`'s `opt`, a `Class`'s `final` and its instance
  variables' `opt`) is absent or `true`, never `false`; and one
  which is "not present if there are none" (a program's `imports`, a
  block's `vars` and `funcs`, a `Call`'s `keywords`, a namespace import's
  `bindings`, a `Class`'s `instanceVars`, `instanceMethods`,
  `instanceFuncs`, `staticVars`, `staticMethods`, and `staticFuncs`) is
  absent or non-empty. So a valid AST has one way to be written, the way a parse
  writes it.
* The rules which span fields hold: no name defined twice in a block's
  `vars` and `funcs`, nor in a program's `imports` (a namespace's name
  among them); an `Import`'s `source` of the form
  <code><i>scheme</i>:<i>path</i></code>, and its `bindings` with no `name`
  twice, and at least one unless it has a `namespace`; no reference, in a
  `Program`'s `body`, to one of its namespace imports' names, which are no
  values (``At `body`: Cannot use namespace `<name>` as a value; ...``); a
  function's parameters in their order, no name or keyword twice; a `Try`'s
  `handler` or `finally`, and its `catchName` only with a `handler`; a `Call`'s
  `keywords` in pairs, no keyword twice; a `VoidWrangler`'s two or more
  operands; and no `object` or `iota` in a `Literal`'s value, at any depth,
  since those have identity and are never data written as itself. A literal's
  value is otherwise not looked into: an AST held in one is data.
* A span, where there is one, is a `record` of a `string` `path` and
  non-negative `int`s `start` and `length`, each optional, and nothing else.
* Every reference to a loop's breaker (`break break` or `break continue`,
  which a `while` binds) is to one which a `Block` around it binds within
  its own `Function`, as an unnamed `break` or `continue` in text must be
  (see [`while`](./blocks.md#while)): ``At `<path>`: Cannot use `break`
  outside a loop.``, or ``At `<path>`: Cannot use `break` here: no loop
  encloses it in this function.`` where a loop outside the `Function` binds
  it, at the reference. This is checked once the tree has passed the rules
  above.
* No stated result goes nowhere, as for a program's text (see
  [blocks](./blocks.md#blocks)): a `Block`'s `result`, or a `Call` (or an
  `Apply`) of `break` with an argument on the `VarRef` of a breaker, which
  gives the value of a `Block` or an `If` whose value is discarded. A
  value is discarded where it is an element of a `Block`'s `statements`, or
  a `Loop`'s `expr`, and so are the values of an `If`'s `then` and `else`
  where the `If`'s is. A breaker's `VarRef` refers to the innermost `Block`
  around it which binds that `breaker`, through any `Function`s between them,
  unless a declaration, a parameter, or an import of the name is nearer. This
  is checked after the references to loops' breakers, and the first such
  result found, depth first, is the error.
* The rules of [classes](./classes.md) hold of each `Class`: what its
  constructor and its static constructor assign and when, what its
  static code and the rest of its code name of
  each other's, and its methods',
  static methods', and helper functions' names, each broken one an error
  with the
  message the parse of a class's text gives (``At `body.funcs[0]`:
  Instance variable `x` is not assigned on every path through the
  constructor.``). This is checked after the results which go nowhere.

The nodes are checked depth first, each node's fields in the order its type
lists them above, and the first problem is a
[Flan AST error](./errors.md#flan-ast-errors), whose message says where in
the tree it is. A value which passes is read as nodes equal to it: an AST
written in a format and read back is the AST it was, spans included, and is
evaluated as the parse it came from would be. For a program to run, the root
must be a `Program` (a bare `Block`, say, is the error ``At the root:
Expected a `Program`; got a `Block`.``); `flan`
[runs](../flan-cmd/README.md#running-an-ast) a file of FVAL1 text which
begins `fval1:` this way.

A runtime error of a program given as an AST is located by its spans, which
point into the source it was parsed from, if any. A host without that source
gives the location as the span's
<code><i>path</i>@<i>start</i>+<i>length</i></code> (see [runtime
errors](./errors.md#runtime-errors)).

## From text to nodes

Each form of the [grammar](./grammar.md#grammar) parses to nodes as follows.
The [desugaring](./desugaring.md) page collects the same transformations by the
methods and intrinsics each form calls.

* A program parses to a `Program`: its imports (below), and its body. A
  program `flan` runs has a `Block` as its body, made as a block's are
  (below), and with `flan --eval`, a lone expression statement (with no `;`
  after it and no `=>`) is the body itself. A top-level program's body is a
  `Function` (next). The `Program`'s span covers its imports and its body;
  the body's covers its statements alone. The source's path, if it has one,
  is in the `Program`'s span alone, and the nodes inside it inherit it.
* A [doc comment](./doc-comments.md#doc-comments) is no node: its text is the
  `doc` of what it documents (the `Program` for the file's, the `VarDef` or
  function statement's `Function`, the `Class`, a class's instance or static
  variable's record or method's, static method's, helper function's, or
  static helper function's `Function`, or the
  parameter's record), and only
  when the parse is asked to keep it; otherwise it is left out.
* A [top-level program](./programs.md#top-level-programs)'s body is a
  `Function` with no `name`, whose `params` are the `required` parameter
  `emit result`, the function it emits its results with, and, when it runs
  against a value (`fvi`'s `it`), a `required` parameter of that value's
  name; and whose `expr` is the `Block` of its statements, made as a
  block's are (below), but with each expression statement _expr_ made
  the call of the emit function with the optional argument
  <code>?<i>expr</i></code>: an `Apply` of `op ()` on the `VarRef` of `emit
  result`, whose `args` is what <code>f(?<i>expr</i>)</code> gives (see optional
  arguments, below). The `?` adds no acceptance of `void` to _expr_'s position;
  a marked statement (<code>?<i>operand</i></code>) has that already. Each node
  made for a statement has the statement's span; the `Function` and its `Block`
  have the span of the statements. An expression parsed by itself, not as a
  statement, is that expression's node.
* A program's [imports](./imports.md#imports) are its `Program`'s
  `imports`, in order, each an `Import`: <code>import { <i>name</i>, <i>key</i>:
  <i>name</i> } from <i>scheme</i>:<i>path</i></code> gives one whose `source`
  is the string <code>"<i>scheme</i>:<i>path</i>"</code> and whose `bindings`
  are <code>{ key: @<i>name</i>, name: @<i>name</i> }</code> and <code>{ key:
  @<i>key</i>, name: @<i>name</i> }</code>. Its span covers it from `import`
  through its source. A namespace import, <code>import <i>namespace</i> from
  <i>scheme</i>:<i>path</i></code>, gives one whose `namespace` is
  <code>@<i>namespace</i></code>, and whose `bindings` are, in order of the
  first reference to each, <code>{ key: @<i>name</i>, name:
  @"<i>namespace</i>.<i>name</i>" }</code> for each name the program refers to
  as <code><i>namespace</i>.<i>name</i></code>, each such reference parsing to
  the `VarRef` of <code><i>namespace</i>.<i>name</i></code> (spanning the
  reference). A program's prelude imports, the [universal
  prelude's](../runtime/imports.md#the-universal-prelude) and then a
  command-line program's [command-line
  prelude's](../runtime/imports.md#the-command-line-prelude), are the first of
  the `imports`, with no span: those of them the program refers to. Reading a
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
  `result`) and is the outer one's `result`, and so on; each nested
  `Block`'s span runs from its first definition to the end of the outer
  one's. The nesting gives each definition the scope it has in the text: a
  `const` or `let` is in scope from the next statement on, and a run of
  adjacent function statements for the whole run and what follows it. So
  `{ const a = 1; f(a); fn g() => a; => g() }` is:

  ```
  Block { vars: [VarDef @a ...], statements: [<f(a)>], result:
    Block { funcs: [Function @g ...], statements: [], result: <g()> } }
  ```

  A program that `flan` runs is a `Block` too, whose text has no braces.
* <code>const <i>name</i> = <i>expression</i></code> is a `VarDef`, and
  <code>let <i>name</i> = <i>expression</i></code> one with `mutable`; `?`
  before the name gives it `opt`. <code>let ?<i>name</i></code> alone is a
  mutable, optional `VarDef` whose `expr` is the empty `Block` (what `void` is).
  <code><i>name</i> = <i>expression</i></code> is a `VarSet`, and
  <code><i>name</i> = ?<i>operand</i></code> one with `opt`.
* <code>fn <i>name</i>(<i>params</i>) <i>block</i></code> is a `Function`, its
  `name` the name if there is one, its `params` the parameters in order (`?`
  marking the `opt` ones, and `...` the `rest` one), and its `expr` the block;
  with <code>=> <i>expression</i></code> in place of the block, its `expr` is
  the expression. If the body uses `return` (not counting the bodies of
  functions inside it), the `expr` is instead a `Block` whose `breaker` is
  `break return`, with no statements, and whose `result` is the block or
  expression; `return` and <code>return
  <i>expression</i></code> are `Call`s of `break` on the `VarRef` of `break
  return`, with no argument or with the expression as its one argument. A body
  which does not use `return` has no such `Block`. A function statement is the
  same `Function`, in a `Block`'s `funcs`.
* <code>class <i>name</i> { ... }</code> is a `Class`, in a `Block`'s `funcs` as
  a function statement is (or, where an operand is wanted, and for a class
  with no name, in expression position, as a function expression is, with
  no `name` for an anonymous class), with `final` for `final class`: its
  `instanceVars` its `const` and `let` members, and a slot (with
  `memberClass`) for each of its `class` members, in order, each `?` giving
  `opt`; its `instanceMethods` the `Function`s of its `public` members, each
  made as <code>fn <i>name</i>(...)</code>'s is; and its `instanceFuncs` those
  of its `fn` members, in order. Its `staticVars`, `staticMethods`, and
  `staticFuncs` are the same of its `static const` and `static let`,
  `static public`, and `static fn` members, and its `staticVars` also has a
  slot (with `memberClass`) for each of its `static class` members.
  Its `superclass` is the expression after <code>extends</code>, or, with
  no `extends`, a `VarRef` of `Object` (with no span).

  Initializers are sugar for assignments in the constructor of their side,
  and every class has both constructors. Its `instanceConstructor` is the
  `Function` of <code>constructor(<i>params</i>) <i>block</i></code>, made
  as <code>fn(<i>params</i>) <i>block</i></code>'s is (with no `name`), when
  no instance variable has an initializer, no parameter is named like an
  instance variable, and _block_ calls `super(...)`.
  When _block_ calls no `super(...)`, the `expr` is a `Block` whose one
  statement is `super()`, a `SuperConstruct` whose `args` is an empty
  array `Literal`, and whose `result` is _block_. When some instance variables
  have initializers, or the class has member classes, the `expr` is a
  `Block` whose `statements` are a `VarSet` of each of them, <code>=
  <i>expression</i></code> (for a member class, its slot `=` the `Class`), in
  the order of the text (with `opt` for <code>const ?<i>name</i></code>), and
  whose
  `result` is the `expr` made as above. A parameter named like an instance
  variable is renamed, and that `Block`'s `statements` begin with a `VarSet`
  of the variable, from a `VarRef` of the new name (with `opt` for an
  optional parameter), in the order of the parameters; a keyword parameter
  keeps its keyword, as `key`. With no `constructor`, its `params`
  are a rest parameter and a keyword rest parameter, and its `expr` (after the
  initializers' `VarSet`s, as above) is a `Block` whose one statement is the
  `SuperConstruct` with references to those as its `args` and `keywords`: it passes all of `new`'s arguments to `super(...)`. The
  parser makes up the names of these parameters, and of a renamed one:
  `new args`, `new keywords`, and <code>param <i>name</i></code>. Each has a
  space in it, so only `#ident(...)` can write it; where the text writes one
  that way, the made-up name is the same followed by a space and the first
  number from 2 which the text does not write (`new args 2`), so that none
  hides or is hidden by a name of the text. Its
  `staticConstructor` is a `Function` with no `name` and no `params` whose
  `expr` is a `Block` of, in the order of the text, a `VarSet` of each static
  variable with an initializer (with `opt` for <code>static const
  ?<i>name</i></code>), and the `Block` of each static block,
  <code>static { <i>statements</i> }</code>; the `Block` is empty if the
  class has neither. `this` is a `VarRef` of `this`, and a
  class-side reference, <code>class.<i>name</i></code> or
  <code>class.<i>name</i>(<i>args</i>)</code>, the getter call or method call on
  a `VarRef` of `class` (spanning the word) that
  <code><i>x</i>.<i>name</i></code> or
  <code><i>x</i>.<i>name</i>(<i>args</i>)</code> is on _x_; once the class's
  body is complete, one which reaches its static state (by `class`, or by
  the class's name) is a `StaticRef`, or the `Call` (or `Apply`) of `op ()`
  on one, as above.
  <code>super(<i>args</i>)</code> is a `SuperConstruct` (spanning from the
  word), whose `args` and `keywords` are the expressions an `Apply` of the
  same arguments would have, and <code>super.<i>name</i></code> and
  <code>super.<i>name</i>(<i>args</i>)</code> the getter call and method
  call on a `Super` (spanning the word).
* An `if` is an `If`, its test the parenthesized expression, `then` its
  first block, and `else` its `else` block, or the `If` of an `else if`.
* A `try` is a `Try`, its `body` its first block, its `handler` the
  `catch`'s block, with `catchName` the name in its parentheses, and its
  `finally` the `finally`'s block. <code>throw <i>x</i></code> is a `Throw`
  whose `problem` is _x_; <code>throw { <i>problem</i>, <i>keyword arguments</i>
  }</code> is one whose `problem` is _problem_ and whose `keywords` is the
  expression a call's keyword arguments are, the record of them (as an
  `Apply`'s, below), a `Literal` of an empty record if there are none.
* <code>new <i>class</i>(<i>arguments</i>)</code> is the call of the class's
  method `op new` with the arguments, as <code><i>class</i>."op
  new"(<i>arguments</i>)</code> is: a `Call` (or an `Apply`, as any call's
  arguments decide) whose `target` is the class and whose `name` is `@"op new"`.
  No node is a construction's own.
* <code>block <i>name</i> { ... }</code> is a `Block` whose `breaker` is
  <code>break <i>name</i></code>. <code>break <i>name</i></code> and
  <code>break <i>name</i> <i>expression</i></code> are a `Call` of `break` on
  the `VarRef` of <code>break <i>name</i></code>, with no argument or with the
  expression as its one argument; <code>breaker <i>name</i></code> is that
  `VarRef`.
* <code>while (<i>condition</i>) <i>block</i></code> is a `Block` with no
  `result` whose `breaker` is `break break` and whose one statement is a `Loop`,
  whose `expr` is a `Block` with no `result` whose `breaker` is `break continue`
  and whose one statement is an `If` with the condition as its `test`, the
  block as `then`, and as `else` a `Call` of `break` on the `VarRef` of
  `break break` with no argument:

  <pre>
  Block { breaker: @"break break", statements: [Loop { expr:
    Block { breaker: @"break continue", statements: [
      If { test: <i>condition</i>, then: <i>block</i>,
        else: Call { target: VarRef @"break break", name: @break,
          args: [] } }] }] }
  </pre>

  The `while`'s value is the outer `Block`'s, which only a `break` gives,
  and the value of its block is never used.

  `break`, <code>break <i>expression</i></code>, and `continue` are the
  `Call`s that `break break`, <code>break break <i>expression</i></code>, and
  `break continue` would be, if `break` and `continue` were not reserved: `Call`s of `break` on the `VarRef`s of
  `break break` and `break continue`.
* A value marked with `?` (<code>return ?<i>operand</i></code>, <code>break
  ?<i>operand</i></code>, <code>break <i>name</i> ?<i>operand</i></code>)
  makes the escape an `Apply` of `break` instead, whose arguments are those of
  an optional argument (the _operand_ as <code>f(?<i>operand</i>)</code> gives
  it): the breaker gets the operand's value, or no argument where it produces
  `void`. A marked result (<code>=> ?<i>operand</i></code>, as a block's result
  or a function's body) and a marked expression statement
  (<code>?<i>operand</i></code>) are the operand's node itself: the mark only
  puts it in a position which accepts `void`.
* So every escape is a `Call` (or, with a marked value, an `Apply`) of
  `break` on a `VarRef`, of a name that a
  `Block`'s `breaker` binds: <code>break <i>name</i></code>, `break break`,
  `break continue`, or `break return`. None of these names is an
  identifier, so no declaration written with an identifier binds one; a
  `VarDef`, a parameter, or a `Function` in a `Block`'s `funcs` may still bind
  one (written with `#ident()`, or given in an AST), and then the escapes in
  its scope call `break` on whatever it binds, as any `Call` would.
* `void` as an expression is the empty `Block`: no statements and no
  `result`.
* `iota()` is an `Iota`, spanning it from `iota` through `)`.
* A variable reference is a `VarRef`.
* A literal with no expression, spread, `delete` entry, or run of holes counted
  by an expression anywhere in it is a `Literal` holding its value, even if it
  is a compound literal. A pickle literal with any of them is a `Call` of the
  intrinsics object's method `pickle`, as [above](#call); and an array or record
  literal with any of them is the calls it desugars to, as [below](#arrays).
* A [message](../data-model/message.md#flan-syntax) is a `Call` of the
  intrinsics object's method `message`, with the message's span, from its `#`
  through its `)`, whatever its arguments (it is never a `Literal`): its
  `args` are its name (a `Literal` of the `symbol`, or the expression in
  parentheses), then the node of its positional arguments, and then, if it
  has keyword arguments, the node of those, each as an `Apply`'s `args` and
  `keywords` are made from a call's arguments ([above](#apply)), with the
  argument list's span. So `#.m(1, k: x)` is `intrinsics.message(@m, [1],
  intrinsics.record(@k, x))`, and `#.m()` is `intrinsics.message(@m, [])`.
* An expression in parentheses is that expression's node: parentheses are
  syntax only.
* A [template](./templates.md#templates) is a `Call` of the intrinsics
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
  hole's keyword arguments, made as a call's `keywords` are, an `Apply`'s
  argument where any is written with `?` or `...:`. A hole written
  <code>&#36;{?<i>operand</i>}</code> has the optional entry <code>value:
  ?<i>operand</i></code>. So `` `a${x}b` `` is:

  ```
  Call { target: Intrinsics, name: @interpolate, args: [
    Literal ["a", "b"],
    Call { target: Intrinsics, name: @record,
      args: [Literal @value, VarRef @x] } ] }
  ```
* Each getter call, method call, bracket form, and call, each prefix
  operator, and each comparison, arithmetic, bitwise, and coercion
  operator,
  is a `Call`, as [above](#call),
  with its plain keyword arguments, if any, as its `keywords`; except that
  a method call or a call with an argument written with `...` or `?`, or
  with a keyword argument written with `?` (`k: ?e`, `:?k`) or a keyword
  spread (`...: e`), is an `Apply`, as [above](#apply). A bracket form's `Call` names
  `op ?[]` where it stands in a position which accepts `void`, and `op []`
  elsewhere (see the Flan page's
  [Producing `void`](./evaluation.md#producing-void)); the parser decides which
  from the syntax around the form, and an AST may name either. A slice
  form's `Call` names `op [..]` (`..`) or `op [..!]` (`..!`), with the start
  and the end as its `args`, the start alone where no end is written, and a
  `Literal` of `0` with no span where no start is written.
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

### Arrays

An array literal with an expression, a spread, a run of holes counted by
an expression, or an indexed entry in it is a chain of method calls: of the
intrinsics object's methods `array` and `emptyArray`, and of arrays' methods
[`append`, `concat`, `with`, and `without`](../data-model/array.md#methods).
Its items fall into pieces, each standing for a stretch of the literal's
text:

| Stretch                                              | Piece                                      |
|:-----------------------------------------------------|:-------------------------------------------|
| literal elements and runs of holes counted by a number | a `Literal` of the array they make       |
| other elements, `e1, e2`                             | the elements                               |
| a spread, `...e`                                     | `intrinsics."infix as"(e, intrinsics.Array)` |
| an optional element, `?e`                            | the `Block` of an [optional argument](#apply) of `e` |
| a run of holes counted by an expression, `hole * e`  | `intrinsics.emptyArray(e)`                 |
| indexed entries with values, `i1: v1, (i2): v2`      | the indices and values, `i1, v1, i2, v2`   |
| indexed entries of `hole`, `i1: hole, (i2): hole`    | the indices, `i1, i2`                      |
| an indexed entry with an optional value, `(i): ?e`   | the index and the optional value           |

Each stretch is as long as it can be. The chain starts with the first piece
as an array: a `Literal` or a call of `emptyArray` as it is, elements as a
call of `array` with them, and a spread as the empty array, a `Literal`
`[]`, which the spread then follows. Each later stretch of elements is
then a `Call` of `append` with them, each later stretch of spreads,
`Literal`s, and runs of holes a `Call` of `concat` with them, each stretch of
indexed entries with values a `Call` of `with` with their indices and
values, each stretch of indexed `hole` entries a `Call` of `without` with
their indices, and each indexed entry with an optional value an `Apply` of
`with` of its own, whose arguments are its index and its value as an
[optional argument](#apply) (so `with` of the index alone, which sets
nothing, where the value produces `void`), on the chain so far, left to right. A
literal whose first piece is an indexed entry starts from the empty array,
`[]`. One piece which is neither a spread nor an indexed entry is the
literal's node itself. An `int` literal index is a `Literal`, and a
parenthesized one the expression in its parentheses. The last call
(or the one piece) has the literal's span; each call before it, the span
from its first piece's text through its last's. So
`[1, (x), ...y, hole * (n), (z)]` is
`[1].append(x).concat(y, intrinsics.emptyArray(n)).append(z)`, written here
with `intrinsics` for an `Intrinsics` node; `[(x), (y)]` is
`intrinsics.array(x, y)`; `[...y, (x)]` is
`[].concat(y).append(x)`; `[...y]` is `[].concat(y)`; and
`[...y, 0: (a), 3: hole, (n): ?b]` is
`[].concat(y).with(0, a).without(3)` followed by an `Apply` of `with` to
`n` and `?b`, each `y` in these standing for its spread's conversion. A
spread's piece is its operand converted to an array by the intrinsics
object's `infix as` (as the [coercion operator](./operators.md#spreads-and-as)
converts), a `Call` of `infix as` with the operand and the class `Array`
(the intrinsics object's getter `Array`, a `Call` of `get Array`),
carrying the operand's span: so `[...y]` is
`[].concat(intrinsics."infix as"(y, intrinsics.Array))`. The conversion is the
syntax's: `concat` itself converts nothing. A spread of a `Literal` array
is the `Literal` itself, which needs no conversion. An optional element is a spread of an array of its operand's
value or of none, as an optional argument is: so `[a, ?b]` is
<code>intrinsics.array(a).concat(<i>the Block</i>)</code>. The pieces are
evaluated left to right, which is the order of the text, each call being made
before the pieces after it are evaluated. A literal whose elements in
parentheses are all literals, such as `[(1)]`, is a `Literal` itself.

### Records

A record literal with an expression, a spread, or a `delete` entry in it is a
chain of method calls in the same way: of the intrinsics object's method
`record`, and of records' methods [`with`, `without`, and
`overlay`](../data-model/record.md#methods). Its entries fall into pieces, each
standing for a stretch of the literal's text:

| Stretch                                           | Piece                                   |
|:--------------------------------------------------|:----------------------------------------|
| entries with a literal key and a literal value    | a `Literal` of the record they make     |
| other key-value entries, `k1: v1, (k2): v2`       | the keys and values, `@k1, v1, k2, v2`  |
| `delete` entries, `k1: delete, (k2): delete`      | the keys, `@k1, k2`                     |
| spreads, `...e1, ...e2`                           | each `e` converted to a record (below)  |
| an optional entry, `k: ?e`                        | the key and the optional value (below)  |

A literal key is a `Literal` of the `symbol` of its name, and a computed key
the expression in its parentheses. Each stretch is as long as it can be. The
chain starts with the first piece as a record: a `Literal` as it is, keys
and values as a call of `record` with them, and anything else as the empty
record, a `Literal` `{}`, which that piece then follows. Each later
stretch of keys and values is then a `Call` of `with` with them, each later
stretch of `delete` entries a `Call` of `without` with their keys, and each
later stretch of spreads and `Literal` pieces a `Call` of `overlay` with
them, on the chain so far, left to right. One piece which is a `Literal` or
keys and values is the literal's node itself. Spans are as for arrays. So
`{ a: 1, b: (x), ...r, c: delete }` is
`{ a: 1 }.with(@b, x).overlay(r).without(@c)`; `{ (k): v }` is
`intrinsics.record(k, v)`; and `{ ...r, a: 1 }` is
`{}.overlay(r, { a: 1 })`, each `r` in these standing for its spread's
conversion, as an array spread's is: a `Call` of the intrinsics object's
`infix as` with the operand and the class `Record` (the intrinsics object's
getter `Record`), so `{ ...r }` is
`{}.overlay(intrinsics."infix as"(r, intrinsics.Record))`, and `overlay` itself
converts nothing. A spread of a `Literal` record is the `Literal` itself.
A [keyword spread](./functions.md#keyword-arguments), `...: e`, is converted
the same way. Each piece wins over the ones
before it, as the literal's entries do: a later entry with a key replaces an
earlier one's value, a `delete` entry removes its key, and a spread's
properties replace those of the same keys before it. A literal whose values
in parentheses are all literals, such as `{ a: (1) }`, is a `Literal`
itself.

An optional entry, `k: ?e`, is an `Apply` of `with` of its own, on the
chain so far, whose arguments are the key and `e` as an
[optional argument](#apply): <code>with(@k, <i>the value</i>)</code> where `e`
produces a value, and `with(@k)`, the key alone, where it produces `void`, which
records' `with` takes as laying nothing. So an omitted entry removes
nothing: an earlier entry or spread's property of the same key stays. The
key is evaluated before the value, as in any entry, since the arguments
are evaluated in order. So `{ a: 1, b: ?x }` is an `Apply` of `with` on
`{ a: 1 }` to the arguments' expression
<code>intrinsics.array(@b).concat(<i>the Block of x</i>)</code>, the `Block`
being an optional argument's, each node of it with the span of the entry. A
literal whose first piece is an optional entry starts from the empty record,
`{}`. An array literal's indexed entry with an optional value is the same, with
arrays' `with`, which likewise takes the index alone as setting nothing.

## The intrinsics object

The comparison, arithmetic, bitwise, coercion, and instance-test operators,
templates, spreads, messages, and the pickle, array, and record literals with
an expression in them, parse to calls of the methods of the
[intrinsics object](../runtime/intrinsics.md), whose `target` is an `Intrinsics`
node. That node stands for the intrinsics object itself: it is evaluated to it
without any lookup, so what an environment binds, the name `intrinsics`
included, has no bearing on what those forms do. Which intrinsics object it is
is a parameter of evaluation, which whatever prepares the program gives (the
standard set, for `fvi` and `flan`), bound once when the program is prepared.
The methods the forms call are the AST's **intrinsics**:

* `infix :==:`, `infix :!=:`: the
  [inter-type equality comparisons](../runtime/comparison.md#the-inter-type-equality-comparisons).
* `infix :<:`, `infix :<=:`, `infix :>:`, `infix :>=:`, `infix :<=>:`: the
  [inter-type ordering comparisons](../runtime/comparison.md#the-inter-type-ordering-comparisons).
* `infix ==`, `infix !=`, `infix <`, `infix <=`, `infix >`, `infix >=`,
  `infix <=>`: the
  [intra-type comparisons](../runtime/comparison.md#the-intra-type-comparisons).
* `infix +`, `infix -`, `infix *`, `infix /`, `infix %`, `infix **`: the
  [arithmetic operators](./operators.md#arithmetic-operators)' methods.
* `infix <<`, `infix >>`, `infix &`, `infix ^`, `infix |`: the
  [bitwise operators](./operators.md#bitwise-operators)' methods.
* `infix as`: the
  [coercion operator](./operators.md#the-coercion-operator-as)'s method.
* `infix instanceof`: the
  [instance-test
  operator](./operators.md#the-instance-test-operator-instanceof)'s
  method.
* `get Array`, `get Record`: the classes `Array` and `Record`, for the
  spreads' conversions (see [Arrays](#arrays) and [Records](#records)).
* `pickle`: the
  [method `pickle`](../data-model/pickle.md#the-method-pickle).
* `message`: the
  [method `message`](../data-model/message.md#the-method-message).
* `interpolate`: the method `interpolate` of the
  [intrinsics object](../runtime/intrinsics.md), which renders a
  [template](./templates.md#templates).
* `array`, `emptyArray`, `record`: the methods `array`, `emptyArray`, and
  `record` of the [intrinsics object](../runtime/intrinsics.md).

An array literal also calls arrays' own methods `append`, `concat`, `with`,
and `without`, and
a record literal records' own methods `with`, `without`, and `overlay`,
which are methods of the value they are called on, not intrinsics.

The other operators and the access forms parse to calls of the methods of
the values they apply to (`op !`, `op []`, `op ?[]`, `op [..]`,
`op [..!]`, `op ()`, <code>get <i>name</i></code>, and so on), which the data
model's types define.

## Example

The program `const n = it.length; [n, hole * (n), n.f(1)]`, as `flan`
parses a program file (a `Program` whose body is a block without braces),
parses to this AST (written in FVAL1, with the spans left out); its array is
`intrinsics.array(n).concat(intrinsics.emptyArray(n)).append(n.f(1))`:

```
#core.flan.ast.Program@1 {
  body: #core.flan.ast.Block@1 {
    statements: [
      #core.flan.ast.Call@1 {
        args: [
          #core.flan.ast.Call@1 {
            args: [
              #core.flan.ast.Literal@1 {
                value: 1
              }
            ],
            name: @f,
            target: #core.flan.ast.VarRef@1 {
              name: @n
            }
          }
        ],
        name: @append,
        target: #core.flan.ast.Call@1 {
          args: [
            #core.flan.ast.Call@1 {
              args: [
                #core.flan.ast.VarRef@1 {
                  name: @n
                }
              ],
              name: @emptyArray,
              target: #core.flan.ast.Intrinsics@1(null)
            }
          ],
          name: @concat,
          target: #core.flan.ast.Call@1 {
            args: [
              #core.flan.ast.VarRef@1 {
                name: @n
              }
            ],
            name: @array,
            target: #core.flan.ast.Intrinsics@1(null)
          }
        }
      }
    ],
    vars: [
      #core.flan.ast.VarDef@1 {
        expr: #core.flan.ast.Call@1 {
          args: [],
          name: @"get length",
          target: #core.flan.ast.VarRef@1 {
            name: @it
          }
        },
        name: @n
      }
    ]
  }
}
```

As `fvi`'s top-level program, the same text is a `Program` whose body is a
`Function` of `emit result` and `it` whose `expr` is that `Block`, but with
its statement an `Apply` of `op ()` on the `VarRef` of `emit result`,
emitting the array.
