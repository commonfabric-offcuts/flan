Classes
=======

A **class statement** defines a
[class](../../src/flan-system/skeletons/core/base/Class.flan), and a **class
expression** is a class written where an operand is expected (see [class
expressions](#class-expressions)). A program makes objects of a class with
[`new`](./expressions.md#construction-new). Each object has state of its own,
its **instance variables**, and methods which operate on that state. Only the
class's code can name an object's instance variables. Other code reaches the
object only through its methods.

<pre>
class <i>name</i> {
  <i>member</i>
  ...
}
final class <i>name</i> { ... }
class <i>name</i> extends <i>superclass</i> { ... }
</pre>

Each member is on a line of its own, or ended by a `;`, as a statement is. That
is so of a member whose body is a block too: `public a() { ... } public b() ...`
on one line is a syntax error. Each member is one of:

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
  ...</code>, so that no subclass can define it (see [`final`
  methods](#final-methods)).
* A **helper function**, <code>fn <i>name</i>(<i>args</i>)
  <i>block</i></code>, or `=>` and an expression in place of the block.
* A **member class**, <code>class <i>name</i> { ... }</code>, with an
  optional `extends`, and `final` before it if no class extends it (see
  [member classes](#member-classes)).
* A **static member**, which is the class's own rather than its objects' (see
  [static members](#static-members)). It is written as one of the forms above,
  other than the constructor, after the word `static`. So a class may have a
  **static variable**, <code>static const <i>name</i></code> or <code>static let
  <i>name</i></code>, with an optional initializer; a **static method**,
  <code>static public <i>name</i>(<i>args</i>) <i>block</i></code>; a **static
  helper function**, <code>static fn <i>name</i>(<i>args</i>)
  <i>block</i></code>; and a **static member class**, <code>static class
  <i>name</i> { ... }</code>. It may also have one **static block**,
  <code>static { <i>statements</i> }</code>.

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

A class statement may be written wherever a [function
statement](./functions.md#function-statements) may. It binds the class's name as
a function statement binds a function's, as a `const` does. Class statements and
function statements next to one another form one run, whose members may refer to
each other, as those of a run of function statements may. Each evaluation of a
class statement makes a new class, with an
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) of its own which
has the class's name. Its superclass is the class its `extends` gives (see
[subclasses](#subclasses)). A class statement with no `extends` is the same as
one with `extends Object`. `Object` there is a name, found as any name is, so it
is the class `Object` of the [universal
prelude](./imports.md#the-universal-prelude) unless the program binds the name
otherwise. No class can extend one marked `final`.

The words `class`, `final`, `public`, `static`, `this`, `extends`, and
`super` are reserved.
The word
`constructor` is not: it begins the constructor only in a class's body,
directly followed by a `(`.

## Class expressions

A class written where an operand is expected is a **class expression**, as a
`fn` written there is a function expression:

<pre>
class <i>name</i>? extends <i>superclass</i>? { ... }
final class <i>name</i>? ... { ... }
</pre>

* Its name is optional. The `.name` of a class with none is `(anonymous)`, and
  that of its metaclass is `metaclass (anonymous)`.
* Each evaluation of it makes a new class, and evaluates its `extends`
  expression too. It is not part of a run, and it binds no name outside itself.
* Its own code (its constructor, methods, helper functions, and static
  members) binds its name, if it has one, as a function expression's body binds
  the function's name. A class with no name binds none. Its objects' code still
  reaches its static state by way of the word `class` (see [class-side
  references](#class-side-references)).
* As a `fn` does, a bare class expression ends the expression it begins:
  `(class {}).name`, not `class {}.name`.
* Where a line break ends a statement, it ends a class too before its `{`, as it
  does the [keyword forms](./blocks.md#keyword-forms). Inside a delimiter, what
  comes before the `{` may be on several lines.
* A statement which is a named class expression and nothing else (not in
  parentheses) is a class statement, as one which is a named `fn` and nothing
  else is a function statement. So `class C {}.name` and `class C {} + 1` are
  errors even as statements: each uses a bare class as an operand. A statement
  which is only a class with no name is an expression statement, and has the
  class as its value.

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

An instance variable is declared by a `const` or a `let` at the top level of the
class's body: `const x`, or <code>const x = <i>expression</i></code> with an
initializer. A `const` one never changes after the constructor assigns it. A
`let` one is **mutable**: the class's methods and helper functions may assign it
after the object is made (see [mutable instance
variables](#mutable-instance-variables)). `const ?x` declares one which may hold
`void`, as a `const ?` declaration's variable may. Each object of a class has
the same instance variables, those which the class's text declares, in the order
declared.

Any instance variable (an `unused` one too) may have a [guard](./guards.md)
after its name: <code>const x :: <i>Guard</i></code>, or <code>let x ::
<i>Guard</i> = <i>expression</i></code>. One which may hold `void` is written
<code>let x :: ?<i>Guard</i></code> (see [guards which allow
`void`](./guards.md#guards-which-allow-void)). `:: void` is a syntax error. The
rules for these guards:

* **When it is evaluated.** The guard is evaluated once for each object, where
  the variable's declaration stands among the initializers, and before the
  variable's own initializer if it has one. This follows the general [evaluation
  order](./guards.md#when-a-guard-is-evaluated).
* **What is checked.** Each value but `void` which the variable is given is
  checked, by a call of <code><i>Guard</i>.assertAccepts(<i>value</i>)</code>.
  The value of an initializer, or of a constructor argument named like the
  variable, is checked as soon as the guard is evaluated and the value is there.
  A value which the constructor's body assigns is checked at that assignment. So
  is each later value of a `let` variable, whether a method, a helper function,
  or a closure inside one assigns it.
* **When a check fails.** The assignment throws what `.assertAccepts()` throws.
  The error is located at the guard for an initializer, at the argument for a
  constructor argument, and otherwise at the assignment. A `let` variable keeps
  the value it had.
* **What it may name.** The guard's name resolves as it would in an initializer
  at that declaration: in the scope of the class's body, by the rules for what
  an initializer may name. No name which is local to the constructor hides it.
  It may not be the variable's own name.
* **How long it is kept.** A `let` variable's guard is kept with the variable. A
  `const` one's is kept only until the object is made.

In the class's code (its constructor, its methods, and its helper
functions, and the functions inside them), an instance variable is named by
its bare name, and is the object's own: a method of `p` reading `x` reads
`p`'s `x`. The code comes after the variable's declaration (see [the order of
members](#the-order-of-members)). A name declared nearer, such as a method's
argument, hides it, as a nearer declaration hides any variable.

An initializer is an assignment of its instance variable at the start of
the [constructor](#the-constructor)'s body, run as the object is made, in
the order of the class's text. Every `const` instance variable is assigned
exactly once when the object is made, by its initializer or by the
constructor, and never changes after; a method or a helper function never
assigns one. What an initializer may use, and the rules for the
assignments, are on the [initialization](./initialization.md) page.

### Mutable instance variables

A `let` instance variable, `let x` or <code>let x = <i>expression</i></code>, is
assigned when the object is made, as a `const` one is, and may be assigned again
after that. `let x` is assigned by its initializer or by the constructor, on
every path, and never holds `void`. `let ?x` (or <code>let x ::
?<i>Guard</i></code>) may hold `void`, and holds it at first if it has no
initializer, as a local `let ?x` does. If the variable has a guard, every
assignment is checked against it, as [above](#instance-variables).

* In the constructor, a `let` instance variable is assigned at least once
  on every path (see [definite
  assignment](./initialization.md#definite-assignment)), and once assigned
  may be assigned again.
* The class's methods and helper functions, its [member
  classes](#member-classes), and the functions inside any of these, assign it as
  a function assigns a local `let`: <code>x = <i>expression</i></code>, a
  compound assignment such as `x += 1`, and <code>x = ?<i>operand</i></code> for
  one declared `let ?x`. A function made in a method sees the variable itself,
  not a copy: a later assignment changes what it reads.
* Nothing else can assign it: not code outside the class, not a subclass's code
  (the variable is private to its class, as every instance variable is), and not
  the class's static code. For other code to change the state, the class has to
  define a method which does.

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

The constructor is what `new` runs on a fresh object, to assign its instance
variables: the initializers first, then the constructor's own body. It is
written as a function is, with `constructor` in place of `fn` and its name. It
has no name, and is not a method: only `new`, and a subclass's `super(...)`, can
run it. It calls the superclass's construction, <code>super(<i>args</i>)</code>,
exactly once on every path (see [subclasses](#subclasses)). If its text has no
such call, it calls `super()`, with no arguments, after the initializers and
before its body. (Java's constructors call it too, but [before the
initializers](https://docs.oracle.com/javase/specs/jls/se21/html/jls-12.html#jls-12.5).)
For a class with no `extends`, whose superclass is `Object`, `super()` does
nothing, so its constructor has no need to call it.

A class with no `constructor` has one which takes any arguments, and passes them
all to `super(...)` after the initializers. For a class with no `extends`, that
is `Object`'s construction, which takes none, so `new` with arguments is an
error.

An argument of the constructor named like an instance variable **is** that
instance variable: the value passed for it is the variable's value, and nothing
else in the constructor assigns it. `constructor(x, y) {}` makes a `Point` of
its arguments. ([CoffeeScript's class
constructors](https://coffeescript.org/#classes) have a similar form,
`constructor: (@x, @y) ->`, which assigns an argument straight to an instance
variable.) The rules for such an argument:

* If the instance variable has a guard, the value passed is checked where the
  variable's declaration stands among the initializers (see [instance
  variables](#instance-variables)). An optional argument which a call omits is
  not checked. If the argument has an [argument
  guard](./functions.md#argument-guards) too, as in `constructor(x :: Base)`,
  that one is checked first, at the call.
* The instance variable may not have an initializer, which would assign it
  twice.
* If the argument is optional (`?x`, or a keyword argument `:?x`), the instance
  variable has to be one which may hold `void` (`const ?x`, or `let x :: ?Int`).
* The argument counts as used, since it gives the variable its value. So it is
  not marked [`unused`](./declarations.md#unused-bindings), though the variable
  may be: `unused const x`.

Any other argument is local to the constructor, as a function's is. No other
declaration in the constructor may have an instance variable's name.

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

A public method, <code>public <i>name</i>(<i>args</i>) <i>body</i></code>, is a
method which each of the class's objects has, under that name: `p.plus(q)` calls
`p`'s `plus`. It may have a [result guard](./functions.md#result-guards) before
the body: <code>:: <i>Guard</i></code>, <code>:: ?<i>Guard</i></code>, or
`:: void`. Its arguments, result guard, and body are like a function's, and so
are those of getters, operator methods, `final` methods, static methods, and
helper functions. In its body, the object's instance variables and helper
functions are in scope by name, and `this` is the object. A method's name is not
a variable: inside the class, a method is called on `this`, as `this.plus(q)`,
or on another object.

The [argument guards](./functions.md#argument-guards) and [result
guard](./functions.md#result-guards) of a method or a helper function are
evaluated once, for all of the class's objects. That is when the class (or its
[run](./functions.md#function-statements)) is settled, before static
initialization. No object exists then, so these guards cannot name instance
variables, member classes, or helper functions. They can name what is bound
outside the class.

No two methods have the same name, and no method is named like an instance
variable, or like a method every object has (`class`, `iota`, `hash`, and
the rest of the [universal
methods](../../src/flan-system/skeletons/core/base/Any.flan)). Those are found
first, so a class cannot replace them. A call of a method which the object does
not have is a runtime error, as it is for any value.

In a method, a bare instance variable is always that of the object whose method
it is. An object's state is private to that object, even from other objects of
its class. So code in a class reads another object's state through that object's
methods (`other.getX()`), not its instance variables.

### Getters and operators

A method may be named by a string literal, for a name which is not an
identifier, as a method call may name one (`p."a b"()`). So a class can define
the methods which the other forms call, under the names those forms use:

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

A class cannot replace the comparisons and the other methods which every object
has, since they are found first. The exception is `op as`. Every value has one,
which by default produces `void`, for no answer (see [universal
methods](../../src/flan-system/skeletons/core/base/Any.flan)), and a class may
define another for its objects. A class also cannot define these for its
objects:

* `op new`, `op instanceof from`, and `op as from`, which are methods of a
  class, and not of its objects. (A class may define `op as from` for itself,
  with a [static method](#static-methods). By default, it gives no answer.)
* A method with an `op` name which no operator calls.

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
<i>body</i></code>, is one which a subclass inherits and may not replace. A
static method may be declared so too, <code>static final public <i>name</i>(...)
...</code>, and then no subclass may define a static method of that name. The
rule is checked as a class is made, since its superclass is known only then (see
[subclasses](#subclasses)). A class which defines a method that a class over it
declares `final` is an error, ``Cannot override final method `<name>` of class
`<superclass>` in class `<class>`.`` (``final static
method`` for a static one), whose problem is
[`MethodNotOverridable`](./errors.md#methodnotoverridable).
A method and a static method are methods of different objects, so a static
method may have the same name as a `final` method.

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
like a helper function: it is private to the class, is named only by its bare
name in the class's code, and is made for each object. Its code has the object's
instance variables and helper functions in scope, as a method's code there would
(see [the order of members](#the-order-of-members)), and may assign a `let`
variable but not a `const` one. In its code, `this` is its own object (or, in
its static code, itself). It may have any members a class has, an `extends`
(evaluated as the member class is made), and `final` before it.

Each object has its own member class: two objects' `Inner`s are different
classes, so an object made by one object's `Inner` is not an instance of the
other's. Its name is the name it is declared with.

The constructor makes each member class where the text has it, among the
instance variables' initializers. So the code which runs as it is made follows
the constructor's rules (see [member
classes](./initialization.md#member-classes) on the initialization page, for
which of its code that is).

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
like a static helper function: it is private to the class, and belongs to its
static side. The class's static constructor makes it, where the text has it,
once for the class itself and once for each class under it (see [class
initialization](./initialization.md#class-initialization)). So each of those
classes has its own, with that class's static variables and static helper
functions in scope. The class's static code names it by its bare name, and the
objects' code reaches it as `class.<name>` (see [class-side
references](#class-side-references)). The code which runs as it is made is the
static constructor's (see [static member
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
object](#the-class-as-an-object)). Its static members are its own state,
methods, and helper functions, as the other members are those of each of its
objects. Each is written as the member it is like, after the word `static`,
which always comes first (`static public`, never `public static`).

The class's **static code** is its static methods, its static helper functions,
its static variables' initializers, and its static block, and the functions
inside them. In it, `this` is the class, and the static variables and static
helper functions are named by their bare names. The rest of a class's code (its
constructor, methods, helper functions, and instance variables' initializers) is
its **objects' code**, in which the instance variables and helper functions are
named by their bare names. Neither kind of code can name the other's members by
their bare names. The objects' code reaches the static side in these ways:

* A [class-side reference](#class-side-references),
  <code>class.<i>name</i></code>, as `class.ORIGIN` or `class.origin()`.
* The class's own name, as `Point.ORIGIN` or `Point.origin()`. Inside the
  class's body, that reaches its static variables and static helper functions,
  and not only its static methods. The static code may use the class's name so
  too.
* `this.class`, which reaches only the methods.

A bare name means the same thing everywhere in the class, since no two of the
instance variables, helper functions, static variables, and static helper
functions may have the same name.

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
class's body, `static const x` or `static const ?x` (and likewise with `let`),
with an optional initializer, <code>= <i>expression</i></code>. Its value is the
class's, and only the class's own code reads it: its static code by its bare
name, and any of its code through a reference to the class (see [class-side
references](#class-side-references)). A subclass has its own copy of each static
variable of the classes over it, made by their static constructors. This
differs, deliberately, from JavaScript and Java (see [class
initialization](./initialization.md#class-initialization)).

Any static variable (`?x` and an `unused` one too) may have a
[guard](./guards.md) after its name, <code>static const x :: <i>Guard</i></code>
or <code>static let x :: <i>Guard</i> = <i>expression</i></code>. The guard
follows the rules for that of an [instance variable](#instance-variables), with
these differences:

* It is evaluated in static initialization, once for the class and once for each
  class under it.
* The assignments which are checked are those of the static constructor, and for
  a `static let`, every later one, by the class's static code.
* Its name resolves as it would in a static initializer at that declaration, and
  no name which is local to the static block hides it.

Every `static const` variable is assigned exactly once, when the class is
made, by its initializer or by the [static block](#static-block), and
never changes after; a static variable with neither is an error. A `static
let` one is assigned at least once, and may be assigned again after, by
the class's static code only (its static block, static methods, and
static helper functions), by the rules for a local `let`. [Static definite
assignment](./initialization.md#static-definite-assignment) has the rules.
The objects' code reads a static variable through a reference to the class
(`class.count`), once the class is [ready](./initialization.md#class-readiness).
It cannot assign one: `class.count` only reads (see [class-side
references](#class-side-references)). To change a `static let` one, it calls a
static method which does.

### Static block

A static block, <code>static { <i>statements</i> }</code>, is code which runs
when the class is made (and when each class under it is), as a block does,
with `this` the class being made. Like `constructor`, a class has **at most
one** static block.

A class's **static constructor** is its static variables' initializers and its
static member classes, in the order of the class's text, followed by its static
block if it has one. It runs when the class is made, and again for each class
under it, on that class's own copies of the static variables. So it has the same
order as the construction of an object, the initializers and then a body. When
it runs, and what it may use, are on the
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
does not end with a `=>`. No declaration in it may have a static variable's
name. Until the static constructor returns, the class is not
[ready](./initialization.md#class-readiness): its static methods may not be
called. If an initializer or a static block fails, that ends the evaluation of
the run, as any statement's error does, and the class is never ready.

The `static { ... }` syntax is that of
[JavaScript](https://tc39.es/ecma262/2026/#sec-class-definitions) (ECMAScript
2022). The order, with all of the static initializers before the one static
block, is that of C#'s [static
constructors](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-constructors),
and of Flan's own construction of objects.

### Static methods

A static method, <code>static public <i>name</i>(<i>args</i>)
<i>body</i></code>, is a method of the class: `Point.origin()` calls `Point`'s
`origin`. Its name is an identifier or a string literal, as a method's is. So a
class can define a getter of its own (`static public "get count"()`, which
`Point.count` calls), or an operator's method of its own. The operators' methods
it may define are those which it may define for its objects, by the same rules,
and `op as from`, the class's side of the [coercion
operator](./operators.md#the-coercion-operator-as), which takes one argument,
the value to convert.

A class's other methods, those every class has (`name`, `superclass`, `op new`,
`op instanceof from`, `accepts`, `assertAccepts`, and those every object has),
are found first, and no static method may have the name of one. No two static
methods have the same name, and none is named like a static variable or a static
helper function. A static method and a method of the class's objects may have
the same name, since they are methods of different objects.

When an argument or result guard of a static method or a static helper function
is evaluated depends on what it names:

* A guard which names a binding from outside the class's static members is
  evaluated once, when the class (or its run) is settled, before static
  initialization.
* A guard which names a `static const` variable or a static member class of the
  class is evaluated once for the class and once for each class under it. That
  is just before the static block runs; or for a static helper function which is
  called [before then](./initialization.md#uses-before-assignment), as it is
  first called. So a `static const` which only the static block assigns cannot
  be a guard.

A static helper function cannot be named as a guard.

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
<i>body</i></code>, is a function of the class's static code. As a helper
function is made for each object, with the object as `this` and its instance
variables in scope, a static one is made for the class, with the class as `this`
and the static variables in scope. It is a function like any other.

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
3. Otherwise, the getter call as written. The class may inherit the getter from
   its superclass, which is known only at run time. If the class does not have
   it, the call is an error when it is made.

And <code>class.m(<i>args</i>)</code> calls the static method `m` (or one every
class has), or otherwise the static helper function `m`, or else is the call as
written, likewise. A call of an operator's method, written with its name
(`class."op ()"(x)`), is that call, whatever the class defines.
<code>class(&#42;<i>message</i>)</code>
[applies a
message](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message)
to the class, as <code>this(&#42;<i>message</i>)</code> does to an object: a
message written out is the call it writes, so `class(*#.m(1))` is `class.m(1)`,
and one made at run time calls the class object's method it names.

Inside the class's body, the class's own name works the same way, wherever it
refers to the class (where nothing between the class statement and the reference
declares the name anew): `Point.ORIGIN` reaches `Point`'s static variable
`ORIGIN`, and `Point.counted(1)` its static helper function `counted`. Unlike
`class.`, this works in the class's static code too, and in the code of a class
inside it, which is how an inner class reaches an outer class's state
(`Outer.count`); it never reaches an object's state. Outside the class's body,
or where the name is declared anew, `Point.x` is the ordinary getter call it
always is. Since a getter the class defines is the one reached wherever there is
one, the two readings agree wherever both could apply. Java is the precedent
here: its [access
rule](https://docs.oracle.com/javase/specs/jls/se21/html/jls-6.html#jls-6.6.1)
(_The Java Language Specification_, section 6.6.1) lets code anywhere within the
body of the top-level class around a `private` member's declaration reach it, so
that a nested class reads `Outer.PRIVATE_STATIC`.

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

This order has two consequences, which we accept. A getter hides the state of
the same name: if `get x` is added to a class which has a static variable `x`,
every read of `class.x` (and `Point.x`) in the class's code becomes a call of
the getter, though that code has not changed. So if code outside the class's
static code has to reach both a getter's result and the state behind it, the two
need different names.

The word `class` is not a value. In an expression, but for where it begins a
class expression, it is a syntax error except in the forms above. A class-side
reference is used only in an object's code. In the class's static code it is a
syntax error, since `class` there would mean the class's own class. That code
names its static variables and static helper functions by their bare names, and
its static methods through `this` (or the class's name). A class-side reference
outside every class's body is a syntax error too, and so is an assignment to
one: only its initializer or the class's static code assigns a static variable,
by its bare name. A read of a static variable before it is assigned is the same
error through a reference to the class as by the bare name. That is so of both
the syntax error, for a read in the static initialization by the class's name,
and the runtime error.

## The order of members

A class's code uses a member by its name only where that name is in scope. As in
a [block](./blocks.md), this goes by the order of the text:

* **A variable,** instance or static, is in scope after its declaration.
* **A helper function or a member class,** static or not, is in scope in its
  **run** and after that. A run is a sequence of members with no variable among
  them: the constructor, the static block, methods, helper functions, and member
  classes. Only a variable's declaration ends it.

So a class which has its variables first has all of its code in one run, in which
the members may use one another freely. The order in the [style
guide](./style.md#classes) is such an order.

```console
$ flan
> class Counter {
|   public bump() :: Int => add(1)
|   let count = 0
|   fn add(n :: Int) :: Int { count += n; return count }
| }
(entry #1):2:27: Cannot use helper function `add` before its declaration: instance variable `count` is declared in between.
```

* To read a variable is to use it, and so is to assign it. An argument of the
  constructor which is named like an instance variable assigns that one.
* The rule is about where code is written, and not about when it runs. So it is
  the same for code in a function or a class inside a member, and all of a
  member class is code of the class around it.
* A [class-side reference](#class-side-references), by `class` or by the class's
  name, uses the static variable, static helper function, or static member class
  which it reaches. A call of a method is not such a use, as a method's name is
  not a variable. So `this.m()` may call a method which is declared later.
* A variable's name means the class's variable in all of the class's body, even
  before its declaration. So a use there is an error, even if a variable of the
  same name is in scope around the class. This differs from a block, where such a
  use is of the variable around it.

What the constructor's code and the static block may use of what is in scope is
on the [initialization](./initialization.md) page.

## Subclasses

A class statement with `extends` defines a **subclass** of the class its
`extends` gives, its **superclass**:

<pre>
class <i>name</i> extends <i>superclass</i> { ... }
</pre>

The _superclass_ is a name, a variable's or a namespace's binding (`extends
Base`, `extends ns.Base`), or an expression in parentheses (`extends (pick(1))`).
Any other expression, such as a call or a getter call, is written in
parentheses, as the class of a [`new`](./expressions.md#construction-new) is.
The _superclass_ is evaluated when the class statement is, as any expression is,
in the scope around the class statement. The function and class statements of a
run are evaluated in order, so a superclass from the same run comes before the
subclass in the text. A name of the run whose statement is not
yet evaluated, the class's own included, is an error to use, ``Cannot use
`<reference>` before its definition is
evaluated.``, whose problem is `core.problem.DefinitionNotEvaluated@1 {
reference }`, _reference_ being the name as the message shows it.

The value of the _superclass_ must be `Object`, or a class which a program
defines and which is not `final`. Other values are errors:

* A value which is not a class is
  ``Cannot use `extends` with <value>: it is not a class.``
  (`core.problem.NotAClass@1`).
* A `final` class is ``Cannot extend class `<class>`: it is final.``
  (`core.problem.NotExtendable@1 { className, sealed? }`). Every metaclass is
  final, and so is every built-in class but `Object` and the four in the next
  item.
* `Value`, `Any`, `DataFormat`, and `InputStream` are **sealed**: only built-in
  classes are under them, and no program can define one. The error for one of
  these is ``Cannot extend class `<class>`: it is sealed.``, with `sealed`
  `true` in its problem.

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

**Methods.** A subclass's objects have its superclass's public methods (getters
and operators' methods included), and its own, which replace those of the same
name. A method is found by the object's class, wherever the call is written: in
`Shape`'s code above, `this.area()` calls `Square`'s `area` for a `Square`, and
`Square`'s `describe` calls `Shape`'s with `super.describe()`. In a subclass's
code, <code>super.<i>name</i></code> and
<code>super.<i>name</i>(<i>args</i>)</code> (and so on, `super."op +"(x)` too,
as after any `.`) call the superclass's method of the name, with `this`
unchanged; one which every object has is `this`'s own. If the superclass has no
such method, the call is a runtime error, ``Cannot call `super.<name>()`: class
`<class>` has no such
method.``, whose problem is `core.problem.SuperLacksMethod@1 { className, name
}`. Helper functions are not methods: a subclass neither has nor replaces its
superclass's.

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
`super()` after the initializers, with no arguments. So if the superclass's
constructor takes arguments, the subclass needs a constructor with
<code>super(<i>args</i>)</code> in it; otherwise `new` is an error, about the
arguments of the superclass's constructor. A subclass with no constructor has
one which runs its initializers, then `super(...)` with all the arguments of
`new`. An instance variable cannot get its value from a method of the object
during construction, as the object is not yet ready. A [mutable instance
variable](#mutable-instance-variables) may be given such a value afterward, by a
method of the object which a static method calls once `new` returns.

This follows JavaScript's [`class ... extends` and
`super`](https://tc39.es/ecma262/2026/#sec-class-definitions), with two
differences. In JavaScript, a call or a property access may follow `extends`
without parentheses. And in JavaScript, `super()` is what gives a subclass's
constructor its object, which is usually one that the topmost class's
constructor began with. So the constructor does nothing with `this` before then,
and its field initializers run as the last part of `super()`. In Flan, `new`
makes the whole object first, so a subclass's initializers, and its
constructor's statements before `super(...)`, may assign its instance variables
before the superclass's construction runs; and a constructor may use `this`
anywhere, but not the object until it is [ready](#readiness).

**The static side.** A subclass's metaclass is under its superclass's (see
[the class as an object](#the-class-as-an-object)), and the subclass has
its superclass's static methods, with `this` the subclass, and its own,
which replace those of the same name: `Square.unit()` above calls `Shape`'s
`unit`, with `this` `Square`. In its static code,
<code>super.<i>name</i>(<i>args</i>)</code> calls the superclass's static
method, with `this` unchanged. Only a constructor may use `super(...)`. A
class's static variables and static helper functions are private to it, as its
other private members are. The subclass has its own copies of them, which the
superclass's static code uses when it runs for the subclass: its static
constructor, as the subclass is made, and its static methods, called on the
subclass. See [class initialization](./initialization.md#class-initialization).

**References.** A [class-side reference](#class-side-references), `class.x`, is
lexical: it reaches the class whose body it is written in, never a subclass, and
reads that class's part of the class the code runs for (in the objects' code,
the object's class). `this.class` is the object's class. Inside a subclass's
body, its superclass's name is not a class-side reference, and
<code><i>Superclass</i>.<i>x</i></code> is the getter call it is anywhere.
<code><i>object</i> instanceof <i>class</i></code> is `true` of the object's
class and every class over it, and a subclass's `.superclass` is its superclass.

Every class has a superclass, so `super` may be written in any class's
code, a class with no `extends` included: there <code>super.<i>name</i></code>
reaches `Object`'s methods, which are those every object has. In a constructor
or an instance variable's initializer, a call of <code>super.<i>name</i></code>
uses the object, which must be [ready](#readiness) by then. `super` is a syntax
error outside every class's body, and anywhere but before `(` or `.`.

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
metaclass's method, which the class defines with its constructor). That makes a
fresh object, with an `iota` of its own which has the class's name; runs the
constructor, which assigns the object's instance variables (see [instance
initialization](./initialization.md#instance-initialization)); and gives the
object. A class with no `constructor` passes all of the arguments to its
superclass's construction, and that of `Object` takes none (see [the
constructor](#the-constructor)).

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

When a program writes an object of a class in the [`debug`
format](../formats/debug.md), the text has only the class's name (which is the
name of the object's `iota`) and the object's sequence number: `#Point(7)`. It
leaves out the object's state, which no program can see. When a host renders a
program's results itself, as a tool, it shows the state too, as a record of the
instance variables (those holding `void` left out).
[`flan --eval`](../tools/flan.md) does so for the value it prints, and
[`fvi`](../tools/fvi.md) for what it writes in the `debug` format.

```console
$ flan
> class P { unused const x; unused const y = 2; constructor(x) {} }
> new P(1)
#P(12) {
  x: 1,
  y: 2
}
```

An object of a subclass shows the instance variables of each of its classes,
from the topmost down. If a class declares one with the same name as one of a
class over it, the one of the class over it has that class's name before it:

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

FVAL1 and FVJ1 cannot write an object, and so not one of a class's.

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
assignments in that side's constructor:

* **The objects' side.** The node's `instanceConstructor` is the one function
  which initializes an object. If the class has initializers, its `expr` is an
  outer `Block` whose `statements` are those, each as an assignment of its
  variable, in the order of the declarations, and whose `result` has the body of
  `constructor`. So `const x = 1` puts `x = 1` in the outer block, before
  `super()`. And `const x` with `constructor() { x = 1 }` puts `x = 1` in the
  constructor's body, after `super()`. Every class's node has an
  `instanceConstructor`: the parser writes in the `super()` which a
  `constructor` does not call, and makes the constructor of a class whose text
  has none (see [desugaring](./desugaring.md#classes)).
* **The static side.** The node's `staticConstructor` is the one function which
  does its static initialization. Its `expr` is a `Block`. The `statements` of
  that are each static variable's initializer and each static member class's
  making, in the order of the class's text. Its `result` is the static block, if
  the class has one, even when `statements` is empty. So `static const K = 1`
  puts `K = 1` in `statements`, with no `result`. And `static const K` with
  `static { K = 1 }` puts the static block in `result`, with empty `statements`.
  That keeps the initializers and the static block distinct. Every class's node
  has a `staticConstructor` too, which is empty if there is nothing to run.

An AST read as data (with the `flanCode` format's [AST
reading](./ast/from-data.md)) is checked for the rules above as a program's text
is, and each broken rule is an error at its path. These rules are only for text:

* An initializer or a member's guard uses no constructor argument, and it uses no
  instance variable which the constructor assigns. In the AST, the constructor's
  arguments are bound before its body's statements.
* The code of a class uses a member only where it is in scope, by [the order of
  members](#the-order-of-members). A `Class` node does not have the order of its
  variables and its methods.

## Errors

Each rule above which a class's text breaks is a syntax error, at where it is
broken. The errors in how a member is written, which come first below, are found
as the class is read. Most of the rest are found of the whole parsed class,
after any result which is not used (see [the errors of
blocks](./blocks.md#errors)). Those are also what the [AST
reader](./errors.md#flan-ast-errors) reports of a class given as data.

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
* ``Cannot assign to `super.<name>`.`` -- an assignment to a call on
  `super`, which assigns nothing. Located at `super`.
* ``Cannot use `extends` except after `class` or a class's name.`` -- the
  word where an expression is read. Located at the word.
* ``An `extends` must be followed by a class, as a name or in parentheses:
  `extends <class>`.`` -- an `extends` followed by neither a name (a variable's,
  or a namespace's binding, `ns.name`) nor an expression in parentheses
  (`extends -x`, `extends this.m()`). Located at the `extends`.
* ``An `extends`'s class must be a name or be in parentheses: write `extends
  (<class>)`.`` -- an `extends` whose class goes on with a call, a getter call, a
  bracket form, or an operator before the `{` (`extends pick(1)`, `extends a.b`).
  Located at the `extends`.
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
* ``Cannot use a `=>` in place of a constructor's block: write `{ ... }`.`` --
  `constructor() => <expression>`. Located at the `=>`.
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
* ``Cannot assign to argument `<name>`.`` -- an assignment in the
  constructor to an argument which is an instance variable (which the value
  passed has bound).
* ``Cannot define method `<name>` twice.``,
  ``Cannot name method `<name>` like an instance variable.``, ``Cannot define
  method `<name>`: every object has a method of that name.``, and ``Cannot name
  helper function `<name>` like an instance variable.`` (or ``member class``) --
  a method's, a helper function's, or a member class's name. Located at the
  method or function. A name which is not an identifier is written as the string
  literal that names it (``Cannot define method `"get class"`: …``).
* ``Cannot define getter `<name>` with arguments: a getter call passes
  none.``, ``Cannot define method `<name>`: it is a class's own method, not
  an object's.`` (`op new`, `op instanceof from`, `op as from`), ``Cannot
  define method `<name>`: no operator a class may define for its objects
  calls it.``, and ``Cannot define method `<name>` with these arguments:
  its operator passes <count>.`` -- a method named for a getter or an
  operator (see [getters and
  operators](#getters-and-operators)) which breaks that kind's
  rules. Located at the method.
* ``Cannot use instance variable `<name>` before its declaration.``, ``Cannot
  assign instance variable `<name>` before its declaration.``, and ``Cannot use
  helper function `<name>` before its declaration: instance variable `<variable>`
  is declared in between.`` (or ``static variable``, ``member class``, and so on)
  -- a use of a member in code which comes before the member is [in
  scope](#the-order-of-members). These are reported before the other rules of a
  class, in the order of the text. An AST read as data does not have this rule.
  Located at the use, which for an argument of the constructor is the argument.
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
  ``class(*...)``, for a message made at run time) -- a
  [class-side reference](#class-side-references) in the
  class's static code, which names its members otherwise. Located at the
  use.
* ``Cannot use `class` except to begin a class or
  `class.<name>`.`` -- the AST reader's, for a `VarRef` of `class class` which
  is not the `target` of a `Call` or of a `StaticRef`. Located at the reference.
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
