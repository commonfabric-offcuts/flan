Classes
=======

A **class statement** defines a class, and a **class expression** makes one
where an operand is wanted (see [class expressions](#class-expressions)): a
[class](../../src/flan-system/skeletons/core/base/Class.flan) whose
objects a program makes with [`new`](./expressions.md#construction-new),
each with state of its own (its **instance variables**) and methods which
operate on that state. An object's instance variables are its own: only its
class's code names them, and other code reaches the object only through its
methods.

<pre>
class <i>name</i> {
  <i>member</i>
  ...
}
final class <i>name</i> { ... }
class <i>name</i> extends <i>superclass</i> { ... }
</pre>

Each member is on a line of its own, or ended by a `;`, as a statement is,
a member whose body is a block included (`public a() { ... } public b()
...` on one line is a syntax error), and is one of:

* An **instance variable**, <code>const <i>name</i></code> or <code>const
  ?<i>name</i></code>, with an optional initializer, <code>=
  <i>expression</i></code>; or a mutable one, the same with `let` in place
  of `const`.
* The **constructor**, <code>constructor(<i>args</i>) <i>block</i></code>, at
  most one. It has no `=>` form, as it gives no value.
* A **public method**, <code>public <i>name</i>(<i>args</i>)
  <i>block</i></code>, or `=>` and an expression in place of the block. Its name
  is a [`memberName`](./grammar.md#productions), as a method call's is: an
  identifier, a reserved word included, or a string literal for a name which
  is not one. That is how a class defines a getter (`public "get size"()`)
  or an operator's method (`public "op +"(other)`).
  A method may be declared `final`, <code>final public <i>name</i>(...)
  ...</code>, so that no subclass defines it (see [`final`
  methods](#final-methods)).
* A **helper function**, <code>fn <i>name</i>(<i>args</i>)
  <i>block</i></code>, or `=>` and an expression in place of the block.
* A **member class**, <code>class <i>name</i> { ... }</code>, with an
  optional `extends`, and `final` before it if no class extends it (see
  [member classes](#member-classes)).
* A **static member**, the class's own rather than its objects': one of the
  forms above but the constructor, after the word `static`, or a static block. A
  **static variable** is <code>static const <i>name</i></code> or <code>static
  let <i>name</i></code>, with an optional initializer, a **static method**
  <code>static public <i>name</i>(<i>args</i>) <i>block</i></code>, a **static
  helper function** <code>static fn <i>name</i>(<i>args</i>)
  <i>block</i></code>, a **static member class** <code>static class
  <i>name</i> { ... }</code>, and at most one **static block** <code>static {
  <i>statements</i> }</code> (see [static
  members](#static-members)).

The words before a member come in this order: `static`, then `final`, then
`public` or `class` (`static final public`, not `final static public`).

The manual calls a class's own members **static** throughout: static
variables, static methods, static helper functions, and the static block. This
is deliberate.
The classic object-oriented term for a static variable is "class variable",
but Flan follows JavaScript's `static`, in its prose as in its syntax.

```scala
class Point {
  const x
  const y

  constructor(x :: Int, y :: Int) {}

  public plus(other :: Point) :: Point {
    return new Point(x + other.getX(), y + other.getY())
  }

  public getX() :: Int => x
  public getY() :: Int => y
}

const p = new Point(1, 2).plus(new Point(10, 20))
```

The class statement stands wherever a [function
statement](./functions.md#function-statements) may, and binds the class's name
as a function statement binds a function's, as a `const` does. Class statements
and function statements next to one another form one run, whose members may
refer to each other, as a run of function statements' may. Each evaluation of a
class statement makes a new class, with an
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) of its own named
the class's name, whose superclass is the class its `extends` gives (see
[subclasses](#subclasses)). A class statement with no `extends` is the same as
one with `extends Object`: `Object` there is a name, found as any name is, so it
is the class `Object` of the [universal
prelude](./imports.md#the-universal-prelude) unless the program
binds the name otherwise. `final` marks a class which no class extends.

The words `class`, `final`, `public`, `static`, `this`, `extends`, and
`super` are reserved.
The word
`constructor` is not: it begins the constructor only in a class's body,
directly followed by a `(`.

## Class expressions

A class written where an operand is wanted is a **class expression**, as a
`fn` written there is a function expression:

<pre>
class <i>name</i>? extends <i>superclass</i>? { ... }
final class <i>name</i>? ... { ... }
</pre>

* Its name is optional. A class with none is named `(anonymous)`: that is
  its `.name`, and its metaclass is `metaclass (anonymous)`.
* It is evaluated where it stands, each time making a new class, its
  `extends` expression evaluated then too. It takes no part in a run: it
  binds no name outside itself.
* Its own code (its constructor, methods, helper functions, and static
  members) binds its name, `(anonymous)` for an anonymous class, as a function
  expression's body binds the function's name. So a class's code reaches the
  class as `#ident("(anonymous)")`, for its static state too (see [class-side
  references](#class-side-references)).
* As a `fn` does, a bare class expression ends the expression it begins:
  `(class {}).name`, not `class {}.name`.
* Where a line break ends a statement, it ends a class too before its `{`, as it
  does the [keyword forms](./blocks.md#keyword-forms). Inside a delimiter, what
  comes before the `{` may be on several lines.
* A statement which is a named class expression and nothing else (not in
  parentheses) is a class statement, as one which is a named `fn` and
  nothing else is a function statement. So `class C {}.name` and `class C
  {} + 1` are the error of a bare class used as an operand, wherever they
  stand. A class with no name standing alone is a class expression, whose
  value is the statement's.

```scala
fn withName(Super) => class extends Super {
  public name() :: Symbol => @named
}

const Named = withName(Object)
const Plain = class {}
```

`withName` makes a new class each time it is called (a "mixin"), and
`Plain.name` is `@"(anonymous)"`.

An anonymous class's
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan), and its
metaclass's and its objects', has no name, so its written form shows its
sequence number (`#Class(3)`), as an anonymous function's does.

## Instance variables

An instance variable is declared by a `const` or a `let` at the top level
of the class's body: `const x`, or <code>const x = <i>expression</i></code>
with an initializer. `const ?x` declares one which may hold `void`, as a
`const ?` declaration's variable may. Any instance variable (`const` or `let`,
`unused` or not) may carry a [guard](./guards.md) after its name: <code>const x
:: <i>Guard</i></code>, or <code>let x :: <i>Guard</i> =
<i>expression</i></code>, or, for one which may hold `void`, <code>let x ::
?<i>Guard</i></code> (see [guards which allow
`void`](./guards.md#guards-which-allow-void)). Following the general [evaluation
order](./guards.md#when-a-guard-is-evaluated), the guard is evaluated where the
variable's declaration stands in the initializer phase (before its initializer,
if it has one), and every non-`void` value is checked by calling
<code><i>Guard</i>.assertAccepts(<i>value</i>)</code> when it exists (skipping
`void` on a variable which may hold it): right away for an initializer or a
constructor argument named like the variable, when the constructor's body
assigns it, and (for `let`) on every later assignment by the class's methods,
helper functions, or closures inside them (a `const` member holds the evaluated
guard only for construction; a guarded `let` member keeps the guard in its
slot). A failed check throws whatever `.assertAccepts()` throws, located at the
guard for an initializer, at the argument for a constructor argument, or at the
assignment for any other assignment (leaving a `let` member's previous value
unchanged). The guard name resolves as an initializer at that declaration would
(in the class body's scope, under the rules for what an initializer may name,
never shadowed by constructor locals, and never the variable's own name). `::
void` is a syntax error. A `let` declares a **mutable** one, which the class's
methods and helper functions may assign after the object is made (see [mutable
instance variables](#mutable-instance-variables)); a `const` one never changes
after the constructor assigns it. The instance variables a class declares are
its metadata, fixed by its text: each of its objects has the same ones, in the
order declared.

In the class's code (its constructor, its methods, and its helper
functions, and the functions inside them), an instance variable is named by
its bare name, and is the object's own: a method of `p` reading `x` reads
`p`'s `x`. A name declared nearer, such as a method's argument, hides it,
as a nearer declaration hides any variable.

An initializer is an assignment of its instance variable at the start of
the [constructor](#the-constructor)'s body, run as the object is made, in
the order of the class's text. Every `const` instance variable is assigned
exactly once when the object is made, by its initializer or by the
constructor, and never changes after; a method or a helper function never
assigns one. What an initializer may use, and the rules for the
assignments, are on the [initialization](./initialization.md) page.

### Mutable instance variables

A `let` instance variable, `let x` or <code>let x = <i>expression</i></code>
(with an optional [guard](#instance-variables), <code>let x ::
<i>Guard</i></code> or <code>let x :: ?<i>Guard</i></code>), is assigned when
the object is made, as a `const` one is, and may be assigned again after: `let
x` is assigned by its initializer or by the constructor, on every path, and
never holds `void`; `let ?x` (or <code>let x :: ?<i>Guard</i></code>) may hold
`void`, and without an initializer starts out holding it, as a local `let ?x`
does. When a `let` instance variable has a guard, the guard is evaluated once at
its declaration during construction and stored with the object's slot, so every
write -- initializer, constructor argument, constructor body, method, helper
function, compound assignment, or closure -- checks any non-`void` value against
it (leaving the previous value unchanged on failure).

* In the constructor, a `let` instance variable is assigned at least once
  on every path (see [definite
  assignment](./initialization.md#definite-assignment)), and once assigned
  may be assigned again.
* The class's methods and helper functions, its [member
  classes](#member-classes), and the functions inside any of these, assign it as
  a function assigns a local `let`: <code>x = <i>expression</i></code>, a
  compound assignment such as `x += 1`, and
  <code>x = ?<i>operand</i></code> for one declared `let ?x`. Where in the
  class's body the variable is declared does not matter, before that code or
  after it. A function made in a method sees the variable itself, not a copy: a later assignment
  changes what it reads.
* Nothing else assigns it: not code outside the class, not a subclass's
  code (to which it is private, as every instance variable is), and not the
  class's static code. A class which lets other code change the state
  defines a method which does.

```console
$ flan
> class Counter {
|   let count = 0
|
|   public bump(n :: Int) :: Int {
|     count += n
|     return count
|   }
|
|   public reader() :: Function => fn () :: Int => count
| }
> const c = new Counter()
> const read = c.reader()
> read()
0
> c.bump(2)
2
> c.bump(3)
5
> read()
5
```

## The constructor

The constructor is what `new` runs on a fresh object, to assign its
instance variables: the initializers first, then the constructor's own
body. It is written as a
function is, with `constructor` in place of `fn` and its name; it has no
name, and is no method: nothing names it but `new`. It calls the
superclass's construction, <code>super(<i>args</i>)</code>, exactly once on
every path (see [subclasses](#subclasses)); one which calls no
`super(...)` calls `super()`, with no arguments, after the initializers,
before its body, as Java's constructors do, as best we know. For a class
with no `extends`, whose superclass is `Object`, that does nothing, so its
constructor need not say it.

A class with no `constructor` has one which takes any arguments, and passes
them all to `super(...)` after the initializers. For a class with no
`extends`, `Object`'s construction takes none, so `new` given arguments is
an error.

An argument of the constructor named like an instance variable **is** that
instance variable: the value passed in its place binds it, and nothing else
in the constructor does. `constructor(x, y) {}` makes a `Point` of its
arguments. (CoffeeScript's class constructors have a similar form,
`constructor: (@x, @y) ->`, which assigns an argument straight to an instance
variable.) If the instance variable has a `::` guard, its guard is evaluated
and the bound value is checked when the variable's declaration is reached in
the initializer phase (located at the constructor argument, and skipping `void`
when an optional argument is omitted); if the argument also has an [argument
guard](./functions.md#argument-guards) (`constructor(x :: Base)`), the
argument's check runs first at the call. An argument named like an instance
variable with an initializer binds it twice, which is an error; an optional one
(`?x`, or a keyword argument `:?x`) is that only for an instance variable which
may hold `void` (`const ?x`, or `let x :: ?Int`). Since the value passed binds
the variable, the argument is read, and is not marked
[`unused`](./declarations.md#unused-bindings) (the variable may be: `unused
const x`). Any other argument is the constructor's own, as a function's is, and
no other declaration in the constructor has an instance variable's name.

The constructor's body assigns each other instance variable without an
initializer, <code><i>name</i> = <i>expression</i></code>, exactly once on
every path through it (at least once, for a `let` one), in a statement of
its body or of a block of an `if` there, which the parser checks (see
[definite assignment](./initialization.md#definite-assignment)).

```scala
class Range {
  const low
  const high

  constructor(a :: Int, b :: Int) {
    if (a <= b) {
      low  = a
      high = b
    } else {
      low  = b
      high = a
    }
  }
}
```

A `return` ends the constructor early. The assignments (and the call of
`super(...)`, if the constructor makes it) must be done by then, as by the end
of the body.

```scala
class Name {
  const text
  const words

  constructor(text :: String) {
    if (text == "") {
      words = []
      return
    }

    words = text.split(" ")
  }
}
```

A constructor gives no value: `new` gives the object. So a `return` in it has no
value, its block does not end with a `=>`, and it takes no [result
guard](./functions.md#result-guards) (including `:: void`).

In what order the pieces of an object's initialization run, and what the
constructor's code may use, are on the
[initialization](./initialization.md#instance-initialization) page.

### Readiness

An object is **ready** once `new` returns it. Its constructor may refer to
`this` anywhere, but a call of one of its methods (or of `super.<name>` on
it) before it is ready ends the run. The rules, and why the error is not
catchable, are on the [initialization](./initialization.md#readiness) page.

## Methods

A public method, <code>public <i>name</i>(<i>args</i>) <i>body</i></code> (or
with a [result guard](./functions.md#result-guards),
<code>:: <i>Guard</i></code>, <code>:: ?<i>Guard</i></code>, or `:: void`,
before the body), is what the class's objects answer to by name: `p.plus(q)`
calls `p`'s `plus`. Its arguments, result guard, and body are a function's (as
are those of getters, operator methods, `final` methods, static methods, and
helper functions); in its body, the object's instance variables and helper
functions are in scope by name, and `this` is the object. A method's or helper
function's [argument guards](./functions.md#argument-guards) and
[result guard](./functions.md#result-guards) are evaluated once when the class
(or its [run](./functions.md#function-statements)) settles, before static
initialization runs, and shared across all objects of the class (no per-object
storage); because no object exists yet, instance variables, member classes,
and helper functions cannot be named in a method's or helper function's guards
(use an outer binding instead). A method's name is not a variable: inside the
class, a method is called on `this`, `this.plus(q)`, or on another object.

No two methods have the same name, and no method is named like an instance
variable, or like a method every object has (`class`, `iota`, `hash`, and
the rest of the [universal
methods](../../src/flan-system/skeletons/core/base/Any.flan)). Those are found
first, so a class cannot replace them. A call of a method no object of the
class has is the runtime error any such call is.

A method's object is the one whose method it is, whatever value the method
is called on: an object's state is private to it, so code in a class reads
another object's state through that object's methods (`other.getX()`), not
its instance variables.

### Getters and operators

A method may be named by a string literal, as a method call may name one
(`p."a b"()`), for a name which is not an identifier. With it, a class
defines the methods the other forms call, under the names those forms use:

* A **getter**, a method named <code>get <i>name</i></code>: `p.size` calls
  `p`'s method `get size`, as for any value. A getter takes no arguments, since
  a getter call passes none.
* An **operator's method**, named <code>op <i>operator</i></code>, which the
  operator calls on its left (or only) operand, as for any value: `op +`, `op
  -`, `op *`, `op /`, `op %`, `op **`, `op <<`, `op >>`, `op &`, `op ^`, `op |`,
  `op !`, and `op ~`; `op []` for the bracket form, `op [..]` and
  `op [..!]` for the slice forms, `op ()` for a call of the object, and
  `op as` for the value's side of
  [`as`](./operators.md#the-coercion-operator-as). Where the operator passes
  a fixed number of arguments, the method declares that many positional
  arguments: one for a binary operator and for `op as`, none for `op !` and
  `op ~`, and none or one for `op +` and `op -`, which are both prefix and
  binary operators.

The comparisons and the other methods every object has are fixed (they are found
first), but for `op as`, which every value has with no answer by default (see
[universal methods](../../src/flan-system/skeletons/core/base/Any.flan)), and
which an object's own replaces. A class's own methods (`op new`, `op instanceof
from`, `op as from`) are not an object's, so a class defines none of those for
its objects (`op as from`, which every class has with no answer by default, it
may define for itself, with a [static method](#static-methods)); nor an `op`
name no operator calls.

```console
$ flan
> class Vec {
|   const x
|   const y
|   constructor(x :: Int, y :: Int) {}
|   public "get size"() :: Int => (x * x) + (y * y)
|   public "op +"(other :: Vec) :: Vec => new Vec(x + other.x, y + other.y)
|   public "get x"() :: Int => x
|   public "get y"() :: Int => y
| }
> const v = new Vec(1, 2) + new Vec(3, 4)
> v.x
4
> v.y
6
> v.size
52
```

A helper function's name is a [`name`](./grammar.md#productions), as a
function statement's is: an identifier which is not a reserved word, or
`#ident(...)`. So is an instance variable's, a static variable's, and a
member class's.

### Final methods

A method declared `final`, <code>final public <i>name</i>(<i>args</i>)
<i>body</i></code>, is one which no class under its class defines: a
subclass inherits it, and may not replace it. A static method may be
declared so too, <code>static final public <i>name</i>(...) ...</code>, and
then no subclass defines a static method of that name. The rule is checked
as a class is made, since its superclass is known only then (see
[subclasses](#subclasses)): a class which defines a method that a class over
it declares `final` is an error, ``Cannot override final method `<name>` of
class `<superclass>` in class `<class>`.`` (``final static method`` for a
static one), whose problem is
[`MethodNotOverridable`](./errors.md#methodnotoverridable). A method and a
static method are different objects' methods, so a static method may share a
`final` method's name.

```console
$ flan
> class A { final public id() :: Symbol => @a }
> class B extends A {}
> new B().id()
@a
```

## Helper functions

A helper function, <code>fn <i>name</i>(<i>args</i>) <i>body</i></code>, is a
function of the class's code: its constructor, methods, and helper functions
call it by name. It is made for each object, as its methods are, with the
object's instance variables, its other helper functions, and `this` in scope,
and is a function like any other: a method may return it, or pass it on, and
it still operates on its own object.

```scala
class Counter {
  const step

  constructor(step :: Int) {}

  public adder() :: Function => add
  fn add(n :: Int) :: Int => n + step
}

const by3 = new Counter(3).adder()
// by3(10) is 13.
```

A helper function's name is not an instance variable's, nor another helper
function's.

## Member classes

A member class, <code>class <i>name</i> { ... }</code> in a class's body, is
to a class what a helper function is: private to the class, named only bare
in its code, and made for each object. Its code has the object's instance
variables and helper functions in scope, as a helper function's code does, and
like that code may assign a `let` variable and not a `const` one. `this` in its
code is its own object (or, in its static code, itself). It may have any members
a class has, an `extends` (evaluated as the member class is made), and `final`
before it.

Each object has its own member class: two objects' `Inner`s are different
classes, so an object made by one object's `Inner` is no `instanceof` the
other's. Its name is the name it is declared with.

The constructor makes each member class where the text has it, among the
instance variables' initializers, so what runs as it is made follows the
constructor's rules (see [member
classes](./initialization.md#member-classes) on the initialization page, which
has what of its code that is).

```console
$ flan
> let log = []
> fn note(x :: Symbol) :: Symbol { log = [...log, x]; return x }
> class O {
|   unused const a = note(@a)
|   unused class I { static { note(@I) } }
|   unused const b = note(@b)
|   constructor() { note(@body) }
| }
> const o = new O()
> log
[
  @a,
  @I,
  @b,
  @body
]
```

```console
$ flan
> class Outer {
|   const n
|   constructor(n :: Int) {}
|   class Inner { public get() :: Int => n }
|   public make() => new Inner()
|   public innerClass() => Inner
| }
> const a = new Outer(1)
> const b = new Outer(2)
> a.make().get()
1
> b.make().get()
2
> a.innerClass() == b.innerClass()
false
```

A **static member class**, <code>static class <i>name</i> { ... }</code>, is
to a static helper function what a member class is to a helper function: made
by the class's static constructor, where the text has it, in each class's
part of a class (see [class initialization](./initialization.md#class-initialization)),
so each class has its own, with the static variables and static helper
functions of that part in scope. The class's static code names it bare; the
objects' code reaches it as `class.<name>` (see [class-side
references](#class-side-references)). What runs as it is made is the static
constructor's code (see [static member
classes](./initialization.md#static-member-classes)).

A member class's name, like a helper function's, is not another member's.

## `this`

In the methods and the helper functions, and the functions inside them,
`this` is the object whose code is running. In the class's [static
code](#static-members), its static block included, it is the class. It is
lexical, as any variable is: a function made inside a method, and called
later, has the same `this`. In the constructor and the instance variables'
initializers, it is the object being made, which may be referred to but
not used until it is [ready](#readiness). Outside a class's code, `this` is
a syntax error.

## Static members

A class is an object too (see [the class as an
object](#the-class-as-an-object)), and its static members are its own, as
the other members are each object's: its state, its methods, and its helper
functions. Each is written as the member it parallels, after the word
`static`, which always comes first (`static public`, never `public
static`).

The class's **static code** is its static methods, its static helper
functions, its static variables' initializers, and its static block, and
the functions inside them. In it, `this` is the class, and the static
variables and static helper functions are named by their bare names. A class's other code (its
constructor, methods, helper functions, and instance variables'
initializers) is its objects', in which the instance variables and helper
functions are named so. Neither names the other's by bare name: the
class's code names the state of only the object it is the code of, as an
object's names only its own. An object's code reaches its class's static
side with a [class-side reference](#class-side-references),
<code>class.<i>name</i></code> (`class.ORIGIN`, `class.origin()`), and any of
the class's code reaches it through the class's own name (`Point.ORIGIN`,
`Point.origin()`), which inside the class's body reaches its static variables
and static helper functions too; or, for its methods only, as `this.class`.
Every bare name means the one thing everywhere in the class:
no two of the instance variables, helper functions, static variables, and
static helper functions have the same name.

```scala
class Point {
  static const ORIGIN = new Point(0, 0)
  static const UNIT

  static {
    UNIT = new Point(1, 1)
  }

  const x
  const y

  constructor(x :: Int, y :: Int) {}

  static public origin() :: Point => ORIGIN
  static public "get count"() :: Int => counted(1)
  static fn counted(n :: Int) :: Int => n

  public getX() :: Int => x
}

const o = Point.origin()
// o.getX() is 0, and Point.origin() is o.
```

### Static variables

A static variable is declared by a `static const` or a `static let` in the
class's body, `static const x` or `static const ?x` (and likewise with
`let`), with an optional initializer, <code>= <i>expression</i></code>. Any
static variable (`static const` or `static let`, including `?x` and `unused`)
may carry a [guard](./guards.md) after its name,
<code>static const x :: <i>Guard</i></code> or
<code>static let x :: <i>Guard</i> = <i>expression</i></code>. Following the
general [evaluation order](./guards.md#when-a-guard-is-evaluated), the guard is
evaluated where the declaration stands in static initialization (before its initializer,
if it has one) and every non-`void` value is checked when it exists: at the
initializer, when the static block assigns it, and (for `static let`) on every
later assignment by the class's static code (a `static const` holds the
evaluated guard only for class initialization; a guarded `static let` keeps the
guard in its class-part slot, per class and subclass). The guard resolves in
the class body's static scope (as a static initializer at that declaration
would, never shadowed by the static block's locals and never naming the
variable itself), with check errors located at the guard for an initializer or
at the assignment for any assignment in the static block or static code
(leaving a `static let`'s previous value unchanged). `:: void` is a syntax
error. Its
value is the class's, and only the class's own code reads it: its static code
by its bare name, and any of its code through a reference to the class (see
[class-side references](#class-side-references)). A subclass has its own copy
of each static variable of the classes over it, made by their static
constructors; this differs, deliberately, from JavaScript and Java (see
[class initialization](./initialization.md#class-initialization)).

Every `static const` variable is assigned exactly once, when the class is
made, by its initializer or by the [static block](#static-block), and
never changes after; a static variable with neither is an error. A `static
let` one is assigned at least once, and may be assigned again after, by
the class's static code only (its static block, static methods, and
static helper functions), by the rules for a local `let`. [Static definite
assignment](./initialization.md#static-definite-assignment) has the rules.
The objects' code reads a static variable through a reference to the class
(`class.count`), once the class is
[ready](./initialization.md#class-readiness), and changes a `static let`
one by calling a static method which does; it does not assign it, not even
through `class.count`, which reads (see [class-side
references](#class-side-references)).

### Static block

A static block, <code>static { <i>statements</i> }</code>, is code which runs
when the class is made (and when each class under it is), as a block does,
with `this` the class being made. Like `constructor`, a class has **at most
one** static block.

A class's **static constructor** is its static variables' initializers and its
static member classes, in the order of the class's text, followed by its static
block if it has one. It runs when the class is made, and again for each class
under it, on that class's own copies of the static variables -- the same
initializers-then-body shape as instance construction. When it runs, and what
it may use, are on the
[initialization](./initialization.md#class-initialization) page.

```console
$ flan
> class Counter {
|   static const START = 10
|   static const STEPS
|   static const LAST
|
|   static {
|     const s = [1, 2, 3]
|     STEPS = s
|     LAST = START + s[2]
|   }
|
|   static public summary() :: String => `${START}, ${STEPS}, ${LAST}`
| }
> Counter.summary()
"10, [1,2,3], 13"
```

The static block assigns each static variable without an initializer as the
constructor assigns an instance variable, on every path through the block (see
[static definite assignment](./initialization.md#static-definite-assignment)).
Because every static initializer runs before the static block, a static
initializer cannot use a static variable that the static block assigns (move
such an initializer into the static block). As a constructor does, the static
block gives no value: a `return` in it ends it early and has no value, and it
does not end with a `=>`. It declares no name which is a static variable's.
Until the static constructor returns, the class is not
[ready](./initialization.md#class-readiness): its static methods may not be
called. An initializer or a static block which fails ends the evaluation of
the run, as any statement's error does, and the class is never ready.

The `static { ... }` syntax follows JavaScript (ECMAScript 2022), while the
order -- all static initializers first, then the one static block -- follows
C#'s static constructor model and mirrors Flan's own instance construction.

### Static methods

A static method, <code>static public <i>name</i>(<i>args</i>)
<i>body</i></code>, is a method of the class: `Point.origin()` calls `Point`'s
`origin`. Its name is an identifier or a string literal, as a method's is, so
that a class defines a getter of its own (`static public "get count"()`, which
`Point.count` calls), or an operator's method on its own side, under the same
rules as a method of an object's: those an object may define, and `op as from`,
the class's side of the [coercion
operator](./operators.md#the-coercion-operator-as), which takes one argument,
the value to convert. A class's other methods, those every class has (`name`,
`superclass`, `op new`, `op instanceof from`, `accepts`, `assertAccepts`, and
those every object has), are found first, and no static method has one's name. No two static methods have the
same name, and none is named like a static variable or a static helper function.
A static method and a method of the class's objects may have the same name: they
are methods of different objects. On a static method or static helper function,
argument and result guards naming outer or run bindings are evaluated once when
the class (or its run) settles, before static initialization; guards naming a
static `const` variable or static member class of the class are allowed and
evaluated once per class part (once for the class and once for each subclass)
at the end of the static declaration phase, just before the static block, or for
a static helper function called [before
then](./initialization.md#uses-before-assignment), as it is first called (so a
static `const` assigned only in the static block cannot be used as a guard, and
static helper functions cannot be named as guards).

```console
$ flan
> class Celsius {
|   const degrees
|   constructor(degrees :: Int) {}
|   static public "op as from"(value :: Int) :: Celsius => new Celsius(value)
|   public "get degrees"() :: Int => degrees
| }
> (21 as Celsius).degrees
21
```

### Static helper functions

A static helper function, <code>static fn <i>name</i>(<i>args</i>)
<i>body</i></code>, is a function of the class's static code, made once, with
the class as `this` and the static variables in scope, as a helper function is
made for each object with the object's. It is a function like any other.

### Class-side references

In an object's code, <code>class.<i>name</i></code> and
<code>class.<i>name</i>(<i>args</i>)</code> are a getter call and a method call
(as on any value) whose target is the class whose body they are written in, the
nearest one where one class statement is inside another's code. Each is a
**class-side reference**, which reaches the class's private state too: where the
class object has no method the call would call, `class.x` gives the static
variable `x`'s value, or the static helper function `x`, and
<code>class.m(<i>args</i>)</code> calls the static helper function `m`. So what
`class.x` reaches is resolved from the class's body, at parse time, in this
order:

1. The getter `get x` of the class object, if it has one: a static getter
   the class defines (`static public "get x"()`), or one every class has
   (`class.name`).
2. Otherwise, the static variable or static helper function `x`.
3. Otherwise, the getter call as written, of a getter the class may
   inherit from its superclass, which only evaluation says: one it does not
   have is an error when the call is made.

And <code>class.m(<i>args</i>)</code> calls the static method `m` (or one every
class has), or otherwise the static helper function `m`, or else is the call as
written, likewise. A call of an operator's method, written with its name
(`class."op ()"(x)`), is that call, whatever the class defines.
<code>class(&#42;<i>message</i>)</code>
[applies a
message](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message)
to the class, as <code>this(&#42;<i>message</i>)</code> does to an object: a
message written out is the call it writes, so `class(*#.m(1))` is `class.m(1)`,
and one made as the program runs calls the class object's method it names.

Inside the class's body, the class's own name works the same way,
wherever it refers to the class (where nothing between the class
statement and the reference declares the name anew): `Point.ORIGIN`
reaches `Point`'s static variable `ORIGIN`, and `Point.counted(1)` its
static helper function `counted`. Unlike `class.`, this works in the
class's static code too, and in the code of a class inside it, which is how
an inner class reaches an outer class's state (`Outer.count`); it never
reaches an object's state. Outside the class's body, or where the name is
declared anew, `Point.x` is the ordinary getter call it always is. Since a
getter the class defines is the one reached wherever there is one, the two
readings agree wherever both could apply. Java is the precedent here, as
best we know: its
[access rule](https://docs.oracle.com/javase/specs/jls/se21/html/jls-6.html#jls-6.6.1)
(_The Java Language Specification_, section 6.6.1) lets code anywhere
within the body of the top-level class around a `private` member's
declaration reach it, so that a nested class reads `Outer.PRIVATE_STATIC`.

The state a class-side reference reaches is the referenced class's part of a
class (see [class initialization](./initialization.md#class-initialization)):
in the class's static code, the part of the class the code runs for (its
`this`, a subclass's when an inherited static method or the static
constructor runs for one); in its objects' code, the part of the object's
class; and in the code of a class inside it, the class's own.

```console
$ flan
> class Temperature {
|   static const FREEZING = 32
|   unused static const scale = @fahrenheit
|   static fn toCelsius(f :: Int) :: Int => (f - 32) * 5 / 9
|   static public of(degrees :: Int) :: Temperature => new Temperature(degrees)
|   static public "get scale"() :: Symbol => @celsius
|
|   const degrees
|   constructor(degrees :: Int) {}
|
|   public isFreezing() :: Boolean => degrees <= class.FREEZING
|   public celsius() :: Int => class.toCelsius(degrees)
|   public warmer() :: Temperature => class.of(degrees + 10)
|   public scale() :: Symbol => class.scale
|   public scaleByName() :: Symbol => Temperature.scale
| }
> const t = new Temperature(50)
> t.isFreezing()
false
> t.celsius()
10
> t.warmer().celsius()
15
> t.scale()
@celsius
> t.scaleByName()
@celsius
```

(The static variable `scale` departs from the [style
guide](./style.md#names)'s `UPPER_SNAKE_CASE` for a class's constants, since
its sharing the getter's name is what the example shows.)

A class-side reference is lexical, where `this.class` is not: `class.of()`
calls the `of` of the class whose body the call is written in, and
`this.class.of()` calls the `of` of the object's class, found when the
call is evaluated, which for an object of a [subclass](#subclasses) is the
subclass's. A class-side reference to a name its body does not show is the
call as written, of a static method it may inherit, found when the call is
evaluated (a class's superclass is whatever its `extends`, or `Object` for
one with none, evaluates to, so the parser cannot know what the class
inherits).

The order has two consequences, both accepted. A getter hides the state of
the same name, so that defining `get x` on a class which has a static
variable `x` turns its code's reads `class.x` (and `Point.x`) from the
variable's value into calls of the getter (with no other change to that
code). And so code which wants to reach both a getter's result and the
state behind it, from outside the class's static code, gives the state a
different name from the getter.

The word `class` is no value: in an expression it is a syntax error but
before `.` and a name. A class-side reference is used only in an object's
code. The class's static code names its static variables and static helper
functions bare, and its static methods through `this` (or the class's
name), and a class-side reference there is a syntax error, since `class`
there would mean the class's own class; so is one outside every class's
body, or an assignment to one. Only its initializer or a static block
assigns a static variable, by its bare name. A static variable read through
a reference to the class before it is assigned is the same runtime error as
one read by its bare name, and one named so in the static initialization,
by the class's name, before it is assigned, is the same syntax error as one
named bare.

## Subclasses

A class statement with `extends` defines a **subclass** of the class its
`extends` gives, its **superclass**:

<pre>
class <i>name</i> extends <i>superclass</i> { ... }
</pre>

The _superclass_ is an operand: a name, a getter or method call, a call, or
an expression in parentheses. It is evaluated when the class statement is,
as any expression is, in the scope around the class statement. The function
and class statements of a run are evaluated in order, so a superclass from
the same run comes before the subclass in the text: a name of the run whose
statement is not yet evaluated, the class's own included, is an error to
use, ``Cannot use `<reference>` before its definition is evaluated.``, whose
problem is `core.problem.DefinitionNotEvaluated@1 { reference }`, _reference_
being the name as a reference to it is written. The value is `Object` or a
class of a class statement which is not `final`: a value which
is not a class is ``Cannot use `extends` with <value>: it is not a
class.`` (`core.problem.NotAClass@1`), and a `final` class is ``Cannot extend
class `<class>`: it is final.`` (`core.problem.NotExtendable@1 {
className, sealed? }`). Every built-in class but `Object` is final, and so is every
metaclass, except `Value`, `Any`, `DataFormat`, and `InputStream`, which are
**sealed**: their subclasses are the built-in classes alone, so no class
statement extends them either, and the error says ``Cannot extend class `<class>`: it is sealed.``,
with `sealed` `true` in its problem.

```console
$ flan
> class Shape {
|   const name
|   constructor(name :: Symbol) {}
|   public describe() :: String => `${name} of area ${this.area()}`
|   public area() :: Int => 0
|   static public unit() :: Shape => new (this)(1)
| }
> class Square extends Shape {
|   const side
|   constructor(side :: Int) {
|     super(@square)
|   }
|   public area() :: Int => side * side
|   public describe() :: String => `${super.describe()}, side ${side}`
| }
> new Square(3).describe()
"@square of area 9, side 3"
> Square.unit().describe()
"@square of area 1, side 1"
```

**Privacy.** What is not `public` is private to the class which declares
it, its subclasses included: its instance variables, helper functions,
static variables, and static helper functions. A subclass reaches its
superclass's state through the superclass's methods. A subclass may declare
an instance variable or a helper function named like one of its
superclass's: the two are different, each named only in its own class's
code, and an object has both.

**Methods.** A subclass's objects have its superclass's public methods
(getters and operators' methods included), and its own, which replace those
of the same name. A method is found by the object's class, wherever the call
is written: in `Shape`'s code above, `this.area()` calls `Square`'s `area`
for a `Square`, and `Square`'s `describe` calls `Shape`'s with
`super.describe()`. In a subclass's code, <code>super.<i>name</i></code> and
<code>super.<i>name</i>(<i>args</i>)</code> (and so on, `super."op +"(x)`
too, as after any `.`) call the superclass's method of the name, with
`this` unchanged; one which every object has is `this`'s own. One the
superclass has none of is a runtime error, ``Cannot call `super.<name>()`:
class `<class>` has no such method.``, whose problem is
`core.problem.SuperLacksMethod@1 { className, name }`. Helper functions are no
methods: a subclass neither has nor replaces its superclass's.

**Construction.** `new` of a subclass makes one object, with the instance
variables of every class from the topmost one defined by a class statement
down to the subclass, all of them there before any constructor runs. Then
the subclass's construction runs: its initializers, then its constructor's
body. In it, <code>super(<i>args</i>)</code> runs the superclass's
construction (its initializers and constructor) on the same object, with
the arguments; for `Object`, it takes none and does nothing. The
constructor calls it exactly once on every path, as a statement of its body,
or of a block of an `if` there, as an instance variable is assigned (see
[the constructor](#the-constructor)). As any constructor, it assigns each
of its class's instance variables exactly once on every path, before
`super(...)` or after it, and uses the object only once it is
[ready](#readiness). A constructor which calls no `super(...)` calls
`super()` after the initializers, with no arguments, so a superclass whose
constructor takes arguments needs <code>super(<i>args</i>)</code> written
(else `new` is an error, of the superclass's constructor's arguments). A
subclass with no constructor has one which runs its initializers, then
`super(...)` with all the arguments of `new`. An instance
variable's value cannot be derived from a method of the object during its
construction, as the object is not yet ready; a [mutable instance
variable](#mutable-instance-variables) may be given its value afterward,
by a method a static method calls once `new` returns.

This follows JavaScript's `class ... extends` and `super`, as best we know,
with one difference. In JavaScript, the object comes from the topmost
class's constructor, so a subclass's constructor does nothing with `this`
before `super()`, and its field initializers run after `super()` returns.
In Flan, `new` makes the whole object first, so a subclass's initializers,
and its constructor's statements before `super(...)`, may assign its
instance variables before the superclass's construction runs; and a
constructor may use `this` anywhere, but not the object until it is
[ready](#readiness).

**The static side.** A subclass's metaclass is under its superclass's (see
[the class as an object](#the-class-as-an-object)), and the subclass has
its superclass's static methods, with `this` the subclass, and its own,
which replace those of the same name: `Square.unit()` above calls `Shape`'s
`unit`, with `this` `Square`. In its static code,
<code>super.<i>name</i>(<i>args</i>)</code> calls the superclass's static
method, with `this` unchanged. `super(...)` is the constructor's alone. A
class's static variables and static helper functions are private to it, as
its other private members are, and the subclass has its own copies of them,
which the superclass's static code (its static constructor, run when the
subclass is made, and its static methods, called on the subclass) uses; see
[class initialization](./initialization.md#class-initialization).

**References.** A [class-side reference](#class-side-references),
`class.x`, is lexical: it reaches the class whose body it is written in,
never a subclass, and reads that class's part of the class the code runs
for (in the objects' code, the object's class). `this.class` is the object's class. Inside a subclass's
body, its superclass's name is no class-side reference, and
<code><i>Superclass</i>.<i>x</i></code> is the getter call it is anywhere.
<code><i>object</i> instanceof <i>class</i></code> is `true` of the object's
class and every class over it, and a subclass's `.superclass` is its
superclass.

Every class has a superclass, so `super` may be written in any class's
code, a class with no `extends` included: there <code>super.<i>name</i></code>
reaches `Object`'s methods, which are those every object has. `super` is a
syntax error in an instance variable's initializer, outside every class's
body, and anywhere but before `(` or `.`.

## The class as an object

A class is an [object](../../src/flan-system/skeletons/core/base/Object.flan),
of a class of its own: its **metaclass**, which `.class` of the class gives, a
class whose one instance is the class (see
[metaclasses](../../src/flan-system/skeletons/core/base/Class.flan#metaclasses)).
The metaclass of `Point` is named `metaclass Point`; its superclass is
`Object`'s metaclass, `metaclass Object` (for a subclass, its superclass's
metaclass); and it is of the class `Class`. `new` of a metaclass is an error, as
its one instance already exists. As the instance of its metaclass, a class is
made as an object is, with a part of each class over it holding that class's
static state (see [class
initialization](./initialization.md#class-initialization)).

```console
$ flan
> import { Class } from core:base
> class P {}
> P.class.name
@"metaclass P"
> P.class.superclass.name
@"metaclass Object"
> P.class.class == Class
true
> P instanceof P.class
true
> P instanceof Class
true
```

## Objects

<code>new <i>class</i>(<i>args</i>)</code> calls the class's `op new` (its
metaclass's method, which the class defines with its constructor), which makes a
fresh object with an `iota` of its own named the class's name, assigns its
instance variables (by the constructor's arguments, then the initializers, then
the rest of the constructor), and gives it. A class with no constructor takes no
arguments.

An object of a class is an
[object](../../src/flan-system/skeletons/core/base/Object.flan): it is compared,
ordered, and hashed by identity, equal only to itself. It has the universal
methods, and its class's public methods. `.class` is its class,
<code><i>object</i> instanceof <i>class</i></code> is `true` of its class and
`Object` (and of every class over its class), and a class's `.name` is its
name (`@Point`) and `.superclass` is `Object` or its superclass.

```console
$ flan
> class P { unused const x; constructor(x) {} }
> const p = new P(1)
> p instanceof P
true
> p.class.name
@P
> P.superclass.name
@Object
> p == p
true
> p == new P(1)
false
```

### Output forms

The [`debug` format](../formats/debug.md) a program writes with writes an
object of a class by its class's name and its sequence number (its `iota`'s
name being its class's): `#Point(7)`. Its state is the object's own, and no
program sees it. A host's own rendering of the results it is given, as
tooling, shows the state too, as a record of the instance variables (those
holding `void` left out): the value [`flan --eval`](../tools/flan.md)
prints, and what [`fvi`](../tools/fvi.md) writes in the `debug` format.

```console
$ flan
> class P { unused const x; unused const y = 2; constructor(x) {} }
> new P(1)
#P(12) {
  x: 1,
  y: 2
}
```

An object of a subclass shows the instance variables of each of its
classes, from the topmost down. A name which a class declares again under
another is shown with its class's name before it in the other's part:

```console
$ flan
> class A { unused const x; constructor(x) {} }
> class B extends A {
|   unused const x
|   unused const y = 3
|   constructor(a, x) { super(a) }
| }
> new B(1, 2)
#B(14) {
  "A.x": 1,
  x: 2,
  y: 3
}
```

A host renders a class with static variables the same way, with its static
variables (those of each of its parts, from the topmost class's down) as
its state: `#Class(Point) { ORIGIN: ... }`.

FVAL1 and FVJ1 write no object, and so none of a class's.

## Doc comments

A [doc comment](./doc-comments.md) may stand before a class statement where
it may stand before a function statement, and in a class's body, before an
instance or static variable, the constructor, a method or static method, or a
helper or static helper function (before its `static`), but not before a
static block. The doc comment of the constructor, a method, or a helper
function documents its arguments in its
[`* args:`](./doc-comments.md#arguments-and-result) as a function's does; the
constructor's has no `* returns:`, since it gives no value.

```scala
---
A point in the plane.
---
class Point {
  ---
  The horizontal coordinate.
  ---
  const x

  ---
  The vertical coordinate.
  ---
  const y

  ---
  Makes a point.

  * args:
    * x: The horizontal coordinate.
    * y: The vertical coordinate.
  ---
  constructor(x :: Int, y :: Int) {}
}
```

## The AST

A class statement is a [`Class`](./ast/ClassAst.md) node, among its block's
`funcs` as a function statement is. On each side, initializers are sugar for
assignments in that side's constructor. The making of an object is one
function in it, its `instanceConstructor`, whose `expr` runs each instance
variable's initializer (as an assignment of the variable, in the order of the
declarations) in an outer initializer-phase `Block` before `constructor`'s own
body in its `result`: so `const x = 1` puts `x = 1` in the outer block before
`super()`, whereas `const x` with `constructor() { x = 1 }` puts `x = 1` in
the constructor's body after `super()`. Every class's node has one: the parser
writes in the `super()` a `constructor` does not call, and makes the
constructor of a class whose text has none (see
[desugaring](./desugaring.md#classes)). Its static initialization is one
function in it, its `staticConstructor`, whose `expr` is a `Block` whose
`statements` are each static variable's initializer and each static member
class's making (in the order of the class's text) and whose `result` is the
static block if it has one (even when `statements` is empty): so
`static const K = 1` puts `K = 1` in `statements` with no `result`, whereas
`static const K` with `static { K = 1 }` puts the static block in `result`
with empty `statements`, keeping the initializer phase and the static block
distinct. Every class's node has one too, empty if there is nothing to run.
An AST read as data (with the `flanCode` format's [AST
reading](./ast/from-data.md)) is checked for the rules above as a program's
text is, each broken rule an error at its path, except the rules of the text
that an initializer or a member's guard uses no constructor argument and no
instance variable which the constructor assigns: in the AST, the constructor's
arguments are bound before its body's statements.

## Errors

Each rule above which a class's text breaks is a syntax error, at where it
is broken. The first eighteen below are found as the class is read; the rest
are found of the whole parsed class, after the [results which go
nowhere](./blocks.md#errors) are, and are what the [AST
reader](./errors.md#flan-ast-errors) reports of a class given as data too.

* ``Cannot use `this` outside a class's code.`` -- `this` anywhere but a
  class's constructor, initializers, methods, helper functions, and static
  members (and the functions inside them). Located at the word.
* ``Cannot use `public` except to begin a method in a class's body.`` and
  ``Cannot use `static` except to begin a static member in a class's
  body.`` -- the word where an expression is read. Located at the word.
* ``Unexpected token `<token>`; expected a class's name, `extends`, or
  `{`.`` -- `class` followed by something else, as where `class` stands
  alone in an expression (`f(class)`). Located at the token.
* ``Cannot use `class.<name>` outside a class's body.`` -- a [class-side
  reference](#class-side-references) anywhere but in a class's
  body. Located at the word `class`.
* ``Cannot assign to `class.<name>`.`` -- an assignment to a class-side
  reference, which is a getter call. Located at the word `class`.
* ``Cannot use `super` outside a class's body.`` -- `super` outside every
  class's code (the AST reader's too). Located at the word.
* ``Cannot use `super` except in a class's constructor, methods, helper
  functions, and static members.`` -- `super` in an instance variable's
  initializer. Located at the word.
* ``Cannot assign to `super.<name>`.`` -- an assignment to a call on
  `super`, which assigns nothing. Located at `super`.
* ``Cannot use `extends` except after `class` or a class's name.`` -- the
  word where an expression is read. Located at the word.
* ``Cannot use `static` after `<word>`: it comes first, as in `static
  <word>`.`` -- `public static`, `const static`, `fn static`, `final
  static`, or `class static`. Located at `static`.
* ``Cannot use `final` after `public`: it comes first, as in `final
  public`.`` -- `public final`. Located at `final`.
* ``Unexpected token `<token>`; expected `public` or `class` after
  `final`.`` -- `final` before any other member (`final fn`, `final
  const`). Located at the token.
* ``Cannot declare a member class without a name.`` -- a [member
  class](#member-classes) with no name. Located at its first word.
* ``Cannot define a class's constructor twice.`` -- a second
  `constructor`. Located at it.
* ``Cannot use a `=>` in place of a constructor's block: write `{ <expression>
  }`.`` -- `constructor() => <expression>`. Located at the `=>`.
* ``Cannot use a `=>` statement in a constructor: it gives no value.`` -- a `=>`
  statement at the top of a constructor's block (`=> ?<expression>` included).
  Located at the `=>`.
* ``Cannot return a value from a constructor.`` -- a `return` with a value in a
  constructor (`return void` and `return ?<expression>` included; the functions
  inside the constructor not counted). Located at the word `return`.
* ``Cannot put a result guard on a constructor.`` -- a
  [result guard](./functions.md#result-guards) on a class's constructor.
  Located at `::`.
* ``Cannot define a class's static block twice.`` -- a second
  [static block](#static-block). Located at its `static`.
* ``Cannot use a `=>` statement in a static block: it gives no value.`` and
  ``Cannot return a value from a static block.`` -- the same in a [static
  block](#static-block), and located likewise.
* ``Cannot declare `<name>` twice.`` (the
  [declaration](./declarations.md) error) -- two instance variables, or an
  instance variable and a helper function or member class, or two helper
  functions or member classes, of one name; or a class's name declared
  twice in its scope. Located at the second.
* ``Cannot bind argument `<name>`.`` -- an assignment in the
  constructor to an argument which is an instance variable (which the value
  passed has bound).
* ``Cannot define method `<name>` twice.``, ``Cannot name method `<name>`
  like an instance variable.``, ``Cannot define method `<name>`: every
  object has a method of that name.``, and ``Cannot name helper function
  `<name>` like an instance variable.`` (or ``member class``) -- a
  method's, a helper function's, or a member class's name. Located at the method or function. A name which is not
  an identifier is written as the string literal that names it
  (``Cannot define method `"get class"`: …``).
* ``Cannot define getter `<name>` with arguments: a getter call passes
  none.``, ``Cannot define method `<name>`: it is a class's own method, not
  an object's.`` (`op new`, `op instanceof from`, `op as from`), ``Cannot
  define method `<name>`: no operator a class may define for its objects
  calls it.``, and ``Cannot define method `<name>` with these arguments:
  its operator passes <count>.`` -- a method named for a getter or an
  operator (see [getters and
  operators](#getters-and-operators)) which breaks that kind's
  rules. Located at the method.
* ``Cannot use `<name>` in an instance variable's initializer: the
  constructor declares an argument of that name.`` (or ``in a guard``, or
  ``in member class `<class>` ``) -- an initializer's, a member's guard's, or
  a member class's use of a name which the constructor declares as an argument
  and which is not an instance variable. Located at the use.
* ``Cannot use instance variable `<name>` in an initializer: only the
  constructor assigns it.`` (or ``in a guard``) -- an initializer's or a
  member's guard's use (directly, or in a function inside an initializer) of
  an instance variable which an argument of the constructor assigns. An
  initializer or guard uses only the instance variables whose initializers
  come before it in the text. A rule of the text alone: an AST read as data
  may have the assignment an initializer becomes (or a member's guard) use
  such a variable, since the constructor's arguments are bound before its
  body's statements. Located at the use.
* ``Cannot use instance variable `<name>` as member class `<class>` is
  made: only the constructor assigns it.`` -- the same, of what runs as a
  member class is made (its superclass expression and its static
  initialization). Located at the use.
* ``Cannot use member class `<name>` before it is made.`` -- a member
  class's superclass which names a member class made after it. Located at
  the name.
* ``Cannot assign to instance variable `<name>` outside the
  constructor.`` -- an assignment of a `const` instance variable in a method
  or a helper function, or in the code of a [member class](#member-classes)
  which isn't the constructor's. Located at the assignment.
* ``Instance variable `<name>` has no initializer, and no constructor
  assigns it.`` -- an instance variable without an initializer which no
  argument or assignment of the constructor assigns, or a class with no
  constructor. Located at the variable.
* ``Cannot bind instance variable `<name>` to an optional argument: declare it
  `const ?<name>`.`` (or `` `let ?<name>` ``, or for one with a guard, `` `const
  <name> :: ?<guard>` `` or `` `let <name> :: ?<guard>` ``) -- a constructor's
  optional argument named like an instance variable which may not hold `void`.
  Located at the argument.
* ``Cannot declare `<name>` in the constructor: it is an instance
  variable's name.`` -- a declaration in the constructor (a `const`, a
  `let`, or a function or class statement) of an instance variable's name.
  Located at the name.
* ``Cannot assign instance variable `<name>` twice.`` -- an assignment in
  the constructor (an initializer included) of a `const` instance variable
  which its argument, its initializer, or an assignment before it (on some
  path) has assigned; or a `let` instance variable with both an initializer
  and a constructor argument of its name. Located at the assignment.
* ``Cannot assign instance variable `<name>` here: a constructor assigns
  one only in a statement of its body, or of a block of an `if` there.``
  -- an assignment of an instance variable in the constructor anywhere
  else: in a loop, a `try`, a named block, an expression, or a function.
  Located at the assignment.
* ``Instance variable `<name>` is not assigned on every path through the
  constructor.`` -- a path through the constructor which reaches its end
  without assigning it. Located at the constructor.
* ``Cannot declare `<name>` in the constructor: it is a member class's
  name.`` -- an argument or declaration of the constructor named like a
  member class. Located at the name. And, of an AST read as data only:
  ``Cannot assign member class `<name>` anything but a class.``, ``Cannot make
  member class `<name>` twice.``, ``Member class `<name>` is not made by the
  constructor.``, and ``Member class `<name>` is not made on every path
  through the constructor.``
* ``Cannot use helper function `<name>` before every instance variable is
  assigned.`` (or ``member class``, or ``static helper function``) -- a use
  in the constructor (its initializers, the functions made in it, and what
  runs as its member classes are made included) of code which reads the
  instance variables, before every one is assigned on some path; in what
  runs as a member class is made, the member class itself and its own
  static helper functions count, and its own slot does not. Located at the
  use.
* ``Cannot use instance variable `<name>` in a method's guard.`` (or ``member
  class``, or ``helper function``, or ``in a helper function's guard``) -- an
  argument or result guard on an instance method or instance helper function
  naming an instance member of the class (those guards are evaluated when the
  class settles, before any object exists). Located at the guard.
* ``Cannot use instance variable `<name>` before it is assigned.`` -- a
  read in the constructor (a function inside it included) which comes
  before the variable is assigned, on some path. Located at the use.
* ``Cannot define static method `<name>` twice.``, ``Cannot name static
  method `<name>` like a static variable.``, ``Cannot name static method
  `<name>` like a static helper function.``, and ``Cannot define static
  method `<name>`: every class has a method of that name.`` -- a static
  method's name; and the getter and operator errors above as they are for
  a static method named for a getter or an operator (``Cannot define
  static method `<name>`: no operator a class may define for itself calls
  it.``, and the like). Located at the method.
* ``Static variable `<name>` has no initializer, and no static block
  assigns it.`` -- a static variable with no initializer which no static
  block assigns. Located at the variable.
* ``Static variable `<name>` is not assigned on every path through the
  static block.`` -- one which the [static block](#static-block) assigns on
  some paths through it but not all. Located at the static block.
* ``Cannot assign static variable `<name>` twice.`` -- a second assignment
  of a `static const` variable on a path, which includes an assignment of
  one which has an initializer. Located at the assignment.
* ``Cannot assign static variable `<name>` here: a static block assigns one
  only in a statement of its body, or of a block of an `if` there.`` -- an
  assignment of a static variable in a static block's loop, `try`, named
  block, expression, or function. Located at the assignment.
* ``Cannot declare `<name>` in a static block: it is a static variable's
  name.`` -- a declaration in a static block (not counting the functions
  inside it) of a static variable's name. Located at the name.
* ``Cannot use static variable `<name>` before it is assigned.`` -- an
  initializer or a static block reading a static variable, by its name or
  through a reference to the class, before the static initialization assigns
  it; or a static method's or static helper function's guard naming a static
  variable that has no initializer (assigned only in the static block). Located
  at the use.
* ``Cannot use static member class `<name>` before it is made.`` -- a static
  member class's superclass, or a static method's or static helper function's
  guard (in an AST read as data), naming a static member class before it is
  made. Located at the name.
* ``Cannot use static helper function `<name>` in a static method's guard.``
  (or ``in a static helper function's guard``) -- an argument or result guard
  on a static method or static helper function naming a static helper function
  of the class (only `static const` variables and static member classes may be
  named there). Located at the guard.
* ``Cannot use static helper function `<name>` before every static
  variable is assigned.`` (or ``static member class``) -- a use in the
  static constructor (the functions made in it included) of code which
  reads the static variables, before every one is assigned on some path.
  Located at the use.
* ``Cannot use instance variable `<name>` in the class's static code.``,
  ``Cannot use helper function `<name>` in the class's static code.``
  (or ``member class``), ``Cannot use static variable `<name>` outside the
  class's static code.``, and ``Cannot use static helper function `<name>`
  outside the class's static code.`` (or ``static member class``) -- one
  side of a class's code naming a member of
  the other's (see [static members](#static-members)). Located
  at the use.
* ``Cannot assign to static variable `<name>` outside a static block.`` --
  an assignment of a `static const` variable in the class's other code, a
  static member class's own included.
  Located at the assignment. An assignment of a `static let` one in the
  objects' code is ``Cannot use static variable `<name>` outside the class's
  static code.``, and of an instance variable in the static code is
  ``Cannot use instance variable `<name>` in the class's static code.``,
  above.
* ``Cannot use `class.<name>` in the class's static code.`` (or
  ``class(*...)``, for a message made as the program runs) -- a
  [class-side reference](#class-side-references) in the
  class's static code, which names its members otherwise. Located at the
  use.
* ``Cannot use `class` except to begin a class or `class.<name>`.`` -- the
  AST reader's, for a `VarRef` of `class class`
  which is not the `target` of a `Call`. Located at the
  reference.
* ``Cannot use `super` except as `super(...)` or `super.<name>`.`` --
  `super` other than as the target of a call. Located at the word.
* ``Cannot apply a message to `super`: name its method, as
  `super.<name>(...)`.`` -- `super(*<message>)`, the
  [application of a
  message](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message)
  to `super`. Located at the word.
* ``Cannot call `super(...)` outside the constructor.`` -- `super(...)` in a
  method, a helper function, or static code. Located at the call.
* ``Cannot call `super(...)` here: a constructor calls it only in a
  statement of its body, or of a block of an `if` there.`` -- `super(...)`
  in the constructor's loop, `try`, named block, expression, or function.
  Located at the call.
* ``Cannot call `super(...)` twice.`` -- a second `super(...)` on a path.
  Located at the call.
* ``The constructor does not call `super(...)` on every path.`` -- a
  constructor which calls it on some paths, but not on all. Located at the
  constructor.
* ``The constructor does not call `super(...)`.`` -- a constructor in an
  AST read as data which calls it on no path. (The parser writes in
  `super()` where the text calls none, so text never breaks this rule.)
  Located at the constructor.

```console
$ flan
> class A { const x; constructor(a) { if (a) { x = 1 } } }
(entry #1):1:20: Instance variable `x` is not assigned on every path through the constructor.
> class A { const x; public x() => x }
(entry #2):1:20: Cannot name method `x` like an instance variable.
```

## Not yet

These are to come: a shorter way to write getters and operator methods, and
a written form for an object of a class through a codec.
