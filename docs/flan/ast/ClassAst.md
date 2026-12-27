Flan AST types: `ClassAst`
==========================

```ts
type ClassAst = #core.flan.ast.Class@1 {
  name :: ?Symbol, doc :: ?String, final :: ?true, superclass :: ExpressionAst,
  instanceVars :: ?[...ClassVarAst],
  instanceConstructor :: FunctionAst, instanceMethods :: ?[...FunctionAst],
  finalMethodNames :: ?[...Symbol], instanceFuncs :: ?[...FunctionAst],
  staticVars :: ?[...ClassVarAst],
  staticConstructor :: FunctionAst, staticMethods :: ?[...FunctionAst],
  staticFinalMethodNames :: ?[...Symbol], staticFuncs :: ?[...FunctionAst],
  unused :: ?true
}
```

`core.flan.ast.Class@1`: a [class](../classes.md). Among a block's `funcs` (see
[`Block`](./BlockAst.md)) it is a class statement, and must have a `name`;
anywhere an expression stands it is a [class
expression](../classes.md#class-expressions), whose `name` is absent for an
anonymous class (whose name is `(anonymous)`). A class expression is evaluated
where it stands, as a `Function` is: its `superclass` in the environment of the
expression, its code in that environment with its name (`(anonymous)` for an
anonymous class) bound to the class, and its static side made, and its
`staticConstructor` called, then; it evaluates to the class. An anonymous
class's `iota`, its metaclass's, and its objects' have no name. Unlike a
function expression, a class's member `Function`s (its constructors, methods,
and helper functions) bind no name of their own in their `expr`: a method's name
is no variable, a helper function's is bound around the class's code with the
other members' names, and a constructor binds no `(anonymous)`. For a class
statement, evaluation makes a new class (an [identity-bearing
object](../../../src/flan-system/skeletons/core/base/Class.flan), so it takes
the next `iota` sequence number, named `name`), under the class `superclass`
gives, and its
[metaclass](../../../src/flan-system/skeletons/core/base/Class.flan#metaclasses)
(taking the number after it, named `metaclass ` and then `name`), bound under
`name` in the block. Once every definition of the block's `funcs` is bound, the
class's parts are made, one of each class from the topmost one made by a class
statement or expression down to this one (see [class
initialization](../initialization.md#class-initialization)), each by that class:
a scope inside the one that class's code runs in, in which `class this` is
bound to this class, each of that class's `staticVars` to a variable of its own
(this class's slot of it), and each of its `staticFuncs` made as a block's
`funcs` are; each of its `staticMethods` made in that scope as a `Function`
would be; and this class's static methods are those of the parts, each name's
from the part of the class nearest this one which defines it. Once every class
of the `funcs` is that far, class by class in the order of the `funcs`, each
part's class's `staticConstructor` is made in that part's scope and called with
no arguments, from the topmost part down. The class's `op new` makes an object
of it: a new object (taking the next `iota` sequence number, named `name` too);
a scope inside the one its objects' code runs in, in which `class this` is bound
to the object (and `class class` to the class), each instance variable to a
variable of its own (the object's slot of it), and each helper function made as
a block's `funcs` are, so that they can call each other; each method made in
that scope as a `Function` would be, bound to the object under its name; then
`instanceConstructor` made in that scope and called with `new`'s arguments
(which makes the object's member classes, each a `Class` assigned to its slot);
and the object given.

A class's superclass is what its `superclass` evaluates to when the class
is made, in the block's scope as it is then: the block's `funcs` are made in order, and a `VarRef` of the name of
one not yet made is an error. Its value is `Object` or a class of a `Class`
which is not `final`. A `Super` or a `SuperConstruct` in the class's code refers
to the superclass, which has no name there. Its objects' methods are
the superclass's objects', and its own, which replace those of the same
name; its static methods likewise, the superclass's bound to the class. A
name in the `finalMethodNames` (or `staticFinalMethodNames`) of a class over
it is an error among its `instanceMethods` (or `staticMethods`), found as it
is made. An
object of it is made with a part of each class of a `Class` from the
topmost one down: each part's scope, slots, helper functions, and methods
made as above, by its own class's code. Then the class's
`instanceConstructor` runs. A `SuperConstruct` in it runs the superclass's
`instanceConstructor` on the same object, in the superclass's part, with its
arguments; for `Object`, it takes none and does nothing. Every
`instanceConstructor` makes that call exactly once on every path. A `Call`
on a `Super` calls the superclass's method its message names with `this`
unchanged:
one every value has, `this`'s own; otherwise, for an object, the one the
superclass's objects have, in the object's part of the class which defines
it, and for a class, the superclass's static method bound to the class.

* `name`: the class's name.
* `doc`: the text of the class statement's
  [doc comment](../doc-comments.md#doc-comments).
* `final`: `true`, for a class declared `final`; not present otherwise.
* `superclass`: the superclass: for a class with no `extends`, a `VarRef` of
  `Object`.
* `instanceVars`: the [instance variables](./ClassVarAst.md), in order, among
  them (marked `memberClass`) the member
  classes' slots, which `instanceConstructor` assigns. Not present if there
  are none. (A `let ?x` without an initializer has the
  initializer `void`, an empty `Block`, as a local `let ?x` does.)
* `instanceConstructor`: the constructor, with no `name` and no `resultGuard`,
  which assigns each of `instanceVars` (an instance variable's initializer is a
  `VarSet` of it there, as is the assignment an argument named like it makes
  in the text, and a member class's making is a `VarSet` of its slot whose
  `expr` is the `Class`), and calls `super(...)` exactly once on every path.
  Its `expr` gives no value, as described below.
  No argument of it, and nothing declared in it, has an instance variable's
  name. What runs as a member class is made (its `superclass`, which may be
  the `VarRef` of a member class made before it and nothing more, and its
  `staticConstructor`) is under the constructor's rules, its own static
  helper functions, `this`, and name included among what it may not use.
  Every class has one.
* `instanceMethods`: the public methods, each with a `name`. Not present if
  there are none.
* `finalMethodNames`: the names of the `instanceMethods` declared `final`, which
  no class under it may define. Not present if there are none.
* `instanceFuncs`: the helper functions, each with a `name`. Not present if
  there are none.
* `staticVars`: the static variables, in order, each as in `instanceVars`,
  among them (marked `memberClass`) the static member classes' slots. Not
  present if there are none.
* `staticConstructor`: the class's static initialization, with no `name`, no
  `args`, and no `resultGuard`, whose `expr` gives no value, as described
  below, and which assigns each of `staticVars` (a static variable's
  initializer is a `VarSet` of it there, and a static member class's making a
  `VarSet` of its slot whose `expr` is the `Class`, in text order, followed by the class's static block if it has one,
  under the same rules as a member class's in `instanceConstructor`). Every
  class has one; its `expr` is an empty `Block` if there is nothing to
  run.
* `staticMethods`: the static methods, each with a `name`. Not present if
  there are none.
* `staticFinalMethodNames`: the names of the `staticMethods` declared `final`.
  Not present if there are none.
* `staticFuncs`: the static helper functions, each with a `name`. Not present
  if there are none.
* `unused`: `true` for a class statement marked
  [unused](../declarations.md#unused-bindings), whose name nothing reads.
  Only a `Class` with a `name` may have it.

A name may appear in only one of `instanceVars`, `instanceFuncs`,
`staticVars`, and `staticFuncs`, and a name in `staticMethods` may not also
be in `staticFuncs`; a duplicate name is an error.

The `expr` of `instanceConstructor` and of `staticConstructor` gives no value:

* It is a `Block`. If that `Block` has a `result`, the `result` is a `Block` as
  well, which holds more of the constructor's body, and the same is so of that
  one's `result`, and so on. So none of them has a `result` which gives a value,
  and each which has a `result` needs `resultOpt`.
* Those `Block`s have no `breakerName`, except that one of them may have `break
  return`. It is the `Block` which the constructor's `return`s end, as in any
  `Function` (see [from text](./from-text.md)).
* The `resultOpt` of the `Function` itself makes no difference.
* Each use of `break return` which refers to that `Block` is a call of `break`
  with no arguments, as a `return` with no value is.

When any `ClassVar` in `instanceVars` (or `staticVars`) has a `guard`,
checking and evaluation pair each member's `guard` with `instanceConstructor`
(or `staticConstructor`) according to whether its `expr` has the
**initializer-phase shape**: an unnamed `Block` (no `breakerName`) with no
`vars` and no `funcs`, whose `statements` are all `VarSet`s of that side's
variables, and (for `instanceConstructor`) whose `result` is present
(holding the constructor's body):

* **With the initializer-phase shape:** on the instance side, any leading
  `VarSet`s in `statements` whose `expr` is a `VarRef` of one of the
  constructor's `args` run first, but for those of variables with a `guard`.
  Then `instanceVars` (or `staticVars`) are walked in order. A variable with a
  `guard` which such a leading `VarSet` assigns is assigned here: its `guard` is
  evaluated and checked right away (at the `Arg`'s span, or `guard`'s if that
  has none). Any more such `VarSet`s of it follow, each checked at its own span.
  Then, if the next `VarSet` in `statements` assigns the variable, it runs, with
  `guard` evaluated just before it, unless it already is, and checked right away
  (at `guard`'s span, or if it already is evaluated, at the `VarSet`'s).
  Otherwise, a `guard` which isn't evaluated yet is evaluated at that position
  (into a temporary slot of the constructor's frame for `const`, or into the
  member's slot for `mutable`) and checked when a later `VarSet` assigns the
  variable (at that `VarSet`'s span). Wherever a `mutable` member's `guard` is
  evaluated, its slot has it from then on.
* **Without the initializer-phase shape** (for example, a hand-written
  `staticConstructor` whose `expr` is a plain static block containing local
  declarations or an `if`, or an `instanceConstructor` whose `expr` directly
  contains `super()`): every guarded member's `guard` is evaluated in `vars`
  order (into temporary slots for `const`, or into the member's slot for
  `mutable`) before `expr` runs, and checked at each assignment in `expr` (at
  that `VarSet`'s span).

Outer and run-scoped argument and result guards on a class's functions are
evaluated once when the class (or its run) settles, before static
initialization runs, in the fixed field order `instanceConstructor`,
`instanceMethods`, `instanceFuncs`, `staticMethods`, `staticFuncs` (each list
in order; within each function, argument guards in order then `resultGuard`).
`ClassAst` groups members by kind and does not record their interleaved order
in source text; since bare immutable name lookups have no side effects, only
error ordering depends on this fixed order. Static-member-scoped argument and
result guards on `staticMethods` and `staticFuncs` are evaluated per class
part at the end of the static declaration phase (just before the static
block), in `staticMethods`-then-`staticFuncs` order. Instance member names are
not allowed in `instanceMethods` or `instanceFuncs` guards.

In the code of `instanceConstructor`, `instanceMethods`, and
`instanceFuncs`, these names are bound as described
above: `class this` and `class class` (which `this` and `class` refer to; see
[from text](./from-text.md)), the names in `instanceVars`, and the names in
`instanceFuncs`. In the code of `staticConstructor`, `staticMethods`, and
`staticFuncs`, these names are bound: `class this`, the names in `staticVars`,
and the names in `staticFuncs`.
A `VarRef` of `class class` may appear only as the `target` of a `Call`, and
only in the first of those (the instance code); inside a class
nested in this one's code, it refers to the nested class. So may a `Super`,
in either, under the rules of [subclasses](../classes.md#subclasses), and
a `SuperConstruct`, as a statement of `instanceConstructor`; inside a class
nested in this one's code, each is the nested class's.

A `Call` whose `target` is a `VarRef` of `class class`, or of the
class's `name` where that refers to this class (no node between declares the
name anew), is a [class-side
reference](../classes.md#class-side-references) to a method of the class
object, called as any call is. A read of the class's private static state is
a [`StaticRef`](./StaticRefAst.md) whose `target` is such a `VarRef`, and a call of
a static helper function is a `Call` of `op ()` on one: the
parser writes these where its resolution of the text (see the
[classes](../classes.md#class-side-references) page) reaches the class's
state. A `StaticRef` names a static variable or static helper function of
this class, one no getter of the class object answers to (one of
`staticMethods`, or one every class has, named <code>get
<i>x</i></code>), and stands only in this class's code (or, by its name, a
class's inside it), not by `class` in its static code. The rules of the
[classes](../classes.md) page hold of them as they do of a class statement's
text (see [ASTs from data](./from-data.md)).
