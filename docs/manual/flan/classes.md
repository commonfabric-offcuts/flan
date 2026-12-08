Classes
=======

A **class statement** defines a class: a [class](../runtime/class.md) whose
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
</pre>

Each member is on a line of its own, or ended by a `;`, and is one of:

* An **instance variable**, <code>const <i>name</i></code> or <code>const
  ?<i>name</i></code>, with an optional initializer, <code>=
  <i>expression</i></code>.
* The **constructor**, <code>constructor(<i>params</i>) <i>block</i></code>, at
  most one.
* A **public method**, <code>public <i>name</i>(<i>params</i>)
  <i>block</i></code>, or `=>` and an expression in place of the block. Its name
  is an identifier, or a string literal for one which is not, as a method call
  names a method: that is how a class defines a getter (`public "get size"()`)
  or an operator's method (`public "op +"(other)`).
* A **helper function**, <code>fn <i>name</i>(<i>params</i>)
  <i>block</i></code>, or `=>` and an expression in place of the block.
* A **static member**, the class's own rather than its objects': one of
  the forms above but the constructor, after the word `static`, or a
  static block. A **static variable** is <code>static const <i>name</i></code>,
  with an optional initializer, a **static method** <code>static public
  <i>name</i>(<i>params</i>) <i>block</i></code>, a **static helper function**
  <code>static fn <i>name</i>(<i>params</i>) <i>block</i></code>, and a **static
  block** <code>static { <i>statements</i> }</code>, any number of them (see
  [static members](#static-members)).

The manual calls a class's own members **static** throughout: static
variables, static methods, static helper functions, and static blocks. This
is deliberate.
The classic object-oriented term for a static variable is "class variable",
but Flan follows JavaScript's `static`, in its prose as in its syntax.

```
class Point {
  const x
  const y

  constructor(x, y) {}

  public plus(other) {
    return new Point(x + other.getX(), y + other.getY())
  }

  public getX() => x
  public getY() => y
}

const p = new Point(1, 2).plus(new Point(10, 20))
```

The class statement stands wherever a
[function statement](./functions.md#function-statements) may: it is a
statement, never an expression, and binds the class's name as a function
statement binds a function's, as a `const` does. Class statements and
function statements next to one another form one run, whose members may
refer to each other, as a run of function statements' may. Each evaluation
of a class statement makes a new class, with an
[`iota`](../runtime/iota.md) of its own named the class's name, whose
superclass is `Object`. Nothing extends a class yet; `final` marks one which
nothing will ever extend, and does nothing more for now.

The words `class`, `final`, `public`, `static`, and `this` are reserved.
The word
`constructor` is not: it begins the constructor only in a class's body,
directly followed by a `(`.

## Instance variables

An instance variable is declared by a `const` at the top level of the
class's body: `const x`, or <code>const x = <i>expression</i></code> with an
initializer. `const ?x` declares one which may hold `void`, as a `const ?`
declaration's variable may. The instance variables a class declares are its
metadata, fixed by its text: each of its objects has the same ones, in the order
declared.

In the class's code (its constructor, its methods, and its helper
functions, and the functions inside them), an instance variable is named by
its bare name, and is the object's own: a method of `p` reading `x` reads
`p`'s `x`. A name declared nearer, such as a method's parameter, hides it,
as a nearer declaration hides any variable.

An initializer is an assignment of its instance variable at the start of
the [constructor](#the-constructor)'s body. It runs as the object is made,
after the constructor's parameters are bound and before the rest of the
constructor, in the order the instance variables are declared. It may use
what is in scope around the class statement, and the instance variables
whose initializers come before it in the text. It may not use `this`, a
helper function, or any other instance variable, including one which the
constructor assigns, by a parameter or in its body, wherever the
constructor is written. It does not name a parameter of the constructor
which is not an instance variable: in the constructor's body, that name
would refer to the parameter.

The rule on the constructor's instance variables is a rule of the text. In
an AST, the constructor's parameters are bound before the assignments the
initializers become, so an AST read as data may have one of those
assignments use an instance variable which a parameter assigns (see [the
AST](#the-ast)).

Every instance variable is assigned exactly once, when the object is made,
and never changes after:

* One with an initializer is assigned by it, and by nothing else.
* One without is assigned by the constructor, on every path through it
  (see [the constructor](#the-constructor)).

A class with an instance variable without an initializer has a
constructor. A method or a helper function never assigns an instance
variable.

## The constructor

The constructor is what `new` runs on a fresh object, to assign its
instance variables: the initializers first, then the constructor's own
body. It is written as a
function is, with `constructor` in place of `fn` and its name; it has no
name, and is no method: nothing names it but `new`.

A parameter of the constructor named like an instance variable **is** that
instance variable: the argument in its place assigns it, and nothing else in the
constructor does. `constructor(x, y) {}` makes a `Point` of its arguments. A
parameter named like an instance variable with an initializer assigns it twice,
which is an error; an optional one (`?x`, or a keyword parameter `x: ?x`) is
that only for an instance variable declared `const ?x`. Any other parameter is
the constructor's own, as a function's is, and no other declaration in the
constructor has an instance variable's name.

The constructor's body assigns each other instance variable without an
initializer with an assignment, <code><i>name</i> = <i>expression</i></code>,
exactly once on every path through it: which the parser checks, as Java checks a
`final` field. An assignment of an instance variable is a statement of the
constructor's body, or of a block of an `if` there (and so on, an `if`'s
blocks nested in an `if`'s); never inside a loop, a `try`, a named block,
an expression, or a function. An `if` without an `else`, or one whose
blocks assign different instance variables, leaves those it does not
assign on every path unassigned. A path which ends in a `throw` makes no
object, and need not assign any.

```
class Range {
  const low
  const high

  constructor(a, b) {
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

Until every instance variable is assigned, the constructor does not read
one which is not yet, and does not use `this` or a helper function (each of
which could reach the object's state before it is whole). After that, it
may use them all. The constructor has no `return`, and gives no value: `new`
gives the object.

## Methods

A public method, <code>public <i>name</i>(<i>params</i>) <i>body</i></code>, is
what the class's objects answer to by name: `p.plus(q)` calls `p`'s `plus`. Its
parameters and body are a function's; in its body, the object's instance
variables and helper functions are in scope by name, and `this` is the object. A
method's name is not a variable: inside the class, a method is called on `this`,
`this.plus(q)`, or on another object.

No two methods have the same name, and no method is named like an instance
variable, or like a method every object has (`class`, `iota`, `hash`, and
the rest of the [universal
methods](../data-model/README.md#universal-methods)). Those are found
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
  `p`'s method `get size`, as for any value. A getter takes no parameters, since
  a getter call passes none.
* An **operator's method**, named <code>op <i>operator</i></code>, which the
  operator calls on its left (or only) operand, as for any value: `op +`, `op
  -`, `op *`, `op /`, `op %`, `op **`, `op <<`, `op >>`, `op &`, `op ^`, `op |`,
  `op !`, and `op ~`; `op []` and `op ?[]` for the bracket forms, `op [..]` and
  `op [..!]` for the slice forms, `op ()` for a call of the object, and
  `op as` for the value's side of
  [`as`](./operators.md#the-coercion-operator-as). Where the operator passes
  a fixed number of arguments, the method takes that many positional
  parameters: one for a binary operator and for `op as`, none for `op !` and
  `op ~`, and none or one for `op +` and `op -`, which are both prefix and
  binary operators.

The comparisons and the other methods every object has are fixed (they are
found first), and a class's own methods (`op new`, `op instanceof from`,
`op as from`) are not an object's, so a class defines none of those for its
objects (`op as from` it may define for itself, with a [static
method](#static-methods)); nor an `op` name no operator calls.

```
$ flan --eval 'class Vec {
  const x
  const y
  constructor(x, y) {}
  public "get size"() => (x * x) + (y * y)
  public "op +"(other) => new Vec(x + other.x, y + other.y)
  public "get x"() => x
  public "get y"() => y
}
const v = new Vec(1, 2) + new Vec(3, 4)
=> [v.x, v.y, v.size]'
[
  4,
  6,
  52
]
```

A helper function's name is always an identifier, as a function
statement's is.

## Helper functions

A helper function, <code>fn <i>name</i>(<i>params</i>) <i>body</i></code>, is a
function of the class's code: its constructor, methods, and helper functions
call it by name. It is made for each object, as its methods are, with the
object's instance variables, its other helper functions, and `this` in scope,
and is a function like any other: a method may return it, or pass it on, and
it still operates on its own object.

```
class Counter {
  const step

  constructor(step) {}

  public adder() => add
  fn add(n) => n + step
}

const by3 = new Counter(3).adder()
// by3(10) is 13.
```

A helper function's name is not an instance variable's, nor another helper
function's.

## `this`

In the constructor, the methods, and the helper functions, and the
functions inside them, `this` is the object whose code is running. In the
class's [static code](#static-members), static blocks included, it is the
class. It is lexical, as
any variable is: a function made inside a method, and called later, has the
same `this`. Anywhere else, including an instance variable's initializer,
`this` is a syntax error.

## Static members

A class is an object too (see [the class as an
object](#the-class-as-an-object)), and its static members are its own, as
the other members are each object's: its state, its methods, and its helper
functions. Each is written as the member it parallels, after the word
`static`, which always comes first (`static public`, never `public
static`).

The class's **static code** is its static methods, its static helper
functions, its static variables' initializers, and its static blocks, and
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

```
class Point {
  static const ORIGIN = new Point(0, 0)
  static const UNIT

  static {
    UNIT = new Point(1, 1)
  }

  const x
  const y

  constructor(x, y) {}

  static public origin() => ORIGIN
  static public "get count"() => counted(1)
  static fn counted(n) => n

  public getX() => x
}

const o = Point.origin()
// o.getX() is 0, and Point.origin() is o.
```

### Static variables

A static variable is declared by a `static const` in the class's body,
`static const x` or `static const ?x`, with an optional initializer, <code>=
<i>expression</i></code>. Its value is the class's, one for the class, never
changing after it is assigned, and only the class's own code reads it: its
static code by its bare name, and any of its code through a reference to the
class (see [class-side references](#class-side-references)).

Every static variable is assigned exactly once, when the class is made, and
never changes after:

* One with an initializer is assigned by it, and by nothing else.
* One without is assigned by the class's static blocks, on every path
  through them (see [static blocks](#static-blocks)).

A static variable with neither is an error, as is an assignment of one
anywhere else.

### Static blocks

A static block, <code>static { <i>statements</i> }</code>, is code which runs
once, when the class is made, as a block does, with `this` the class. A class
has any number of them. Each is a block of its own: what it declares is its own,
and the next one does not see it.

A class's **static initialization** is its static variables' initializers
and its static blocks, evaluated in the order the class's text has them. It
runs when the class statement is evaluated, once the names of its run (see
[the class statement](#classes)) are all bound, and once every class of the
run has its static methods and static helper functions: class by class, in
the order of the run, each in its static scope. So an initializer or a
static block may use the run's functions and classes, its own class
included (`new Point(0, 0)` above), the class's static methods and static
helper functions, `this`, and the static variables assigned before it.

```
$ flan --eval 'class Counter {
  static const START = 10
  static const steps
  static const last

  static {
    const s = [1, 2, 3]
    steps = s
    last = START + s[2]
  }

  static public summary() => [START, steps, last]
}
=> Counter.summary()'
[
  10,
  [
    1,
    2,
    3
  ],
  13
]
```

A static block assigns a static variable without an initializer with an
assignment, <code><i>name</i> = <i>expression</i></code>, exactly once on every
path through the static initialization, as the constructor assigns an instance
variable (see [the constructor](#the-constructor)): the assignment is a
statement of a static block's body, or of a block of an `if` there (and so on),
never inside a loop, a `try`, a named block, an expression, or a function. The
paths run through the static blocks in order, as one: a variable which one
block assigns is assigned for the blocks after it, and a second assignment
of it, in the same block or a later one, is an error. A static block comes
after the declaration of each static variable it assigns, as an assignment
comes after its variable's declaration. A static block has no `return`,
and gives no value. A static block declares no name which is a static
variable's.

The static initialization reads no static variable before it is assigned,
by its bare name or through a reference to the class (`Point.UNIT`): which
the parser checks, as for the constructor. Unlike the constructor, it may
use `this`, the static methods, and the static helper functions before
every static variable is assigned, and a static variable read before it is
assigned (which only code it calls can do) is a runtime error, ``Cannot use
static variable `<name>` of class `<class>` before it is initialized.``,
whose problem is `core.problem.StaticVariableNotInitialized@1 { class, name
}`. An initializer or a static block which fails ends the evaluation of the
run, as any statement's error does.

JavaScript is the precedent for static blocks, as best we know: ECMAScript
2022 added class static blocks, `static { ... }`, any number of which run
in order with the class's static fields' initializers when the class is
defined.

### Static methods

A static method, <code>static public <i>name</i>(<i>params</i>)
<i>body</i></code>, is a method of the class: `Point.origin()` calls `Point`'s
`origin`. Its name is an identifier or a string literal, as a method's is, so
that a class defines a getter of its own (`static public "get count"()`, which
`Point.count` calls), or an operator's method on its own side, under the same
rules as a method of an object's: those an object may define, and `op as from`,
the class's side of the [coercion
operator](./operators.md#the-coercion-operator-as), which takes one argument,
the value to convert. A class's other methods, those every class has (`name`,
`superclass`, `op new`, `op instanceof from`, and those every object has), are
found first, and no static method has one's name. No two static methods have the
same name, and none is named like a static variable or a static helper function.
A static method and a method of the class's objects may have the same name: they
are methods of different objects.

```
$ flan --eval 'class Celsius {
  const degrees
  constructor(degrees) {}
  static public "op as from"(value) => new Celsius(value)
  public "get degrees"() => degrees
}
=> (21 as Celsius).degrees'
21
```

### Static helper functions

A static helper function, <code>static fn <i>name</i>(<i>params</i>)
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
3. Otherwise, nothing, which is a syntax error.

And <code>class.m(<i>args</i>)</code> calls the static method `m` (or one every
class has), or otherwise the static helper function `m`, or else is a syntax
error. A call of an operator's method, written with its name
(`class."op ()"(x)`), is that call, whatever the class defines.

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

```
$ flan --eval 'class Temperature {
  static const FREEZING = 32
  static const scale = @fahrenheit
  static fn toCelsius(f) => (f - 32) * 5 / 9
  static public of(degrees) => new Temperature(degrees)
  static public "get scale"() => @celsius

  const degrees
  constructor(degrees) {}

  public isFreezing() => degrees <= class.FREEZING
  public celsius() => class.toCelsius(degrees)
  public warmer() => class.of(degrees + 10)
  public scales() => [class.scale, Temperature.scale]
}
const t = new Temperature(50)
=> [t.isFreezing(), t.celsius(), t.warmer().celsius(), t.scales()]'
[
  false,
  10,
  15,
  [
    @celsius,
    @celsius
  ]
]
```

A class-side reference is lexical, where `this.class` is not: `class.of()`
calls the `of` of the class whose body the call is written in, and
`this.class.of()` calls the `of` of the object's class, found when the
call is evaluated. The two are the same class for now, while a class has
no subclasses (see [not yet](#not-yet)).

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

## The class as an object

A class is an [object](../runtime/object.md), of a class of its own: its
**metaclass**, which `.class` of the class gives, a class whose one
instance is the class (see [metaclasses](../runtime/class.md#metaclasses)).
The metaclass of `Point` is named `metaclass Point`; its superclass is
`Object`'s metaclass, `metaclass Object`; and it is of the class `Class`.
`new` of a metaclass is an error, as its one instance already exists.

```
$ flan --eval 'import { Class } from core:base
class P {}
=> [P.class.name, P.class.superclass.name, P.class.class == Class, P instanceof P.class, P instanceof Class]'
[
  @"metaclass P",
  @"metaclass Object",
  true,
  true,
  true
]
```

## Objects

<code>new <i>class</i>(<i>args</i>)</code> calls the class's `op new` (its
metaclass's method, which the class defines with its constructor), which makes a
fresh object with an `iota` of its own named the class's name, assigns its
instance variables (by the constructor's parameters, then the initializers, then
the rest of the constructor), and gives it. A class with no constructor takes no
arguments.

An object of a class is an [object](../runtime/object.md): it is compared,
ordered, and hashed by identity, equal only to itself. It has the
universal methods, and its class's public methods. `.class` is its class,
<code><i>object</i> instanceof <i>class</i></code> is `true` of its class and
`Object`, and a class's `.name` is its name (`@Point`) and `.superclass` is
`Object`.

```
$ flan --eval 'class P { const x; constructor(x) {} }; const p = new P(1); => [p instanceof P, p.class.name, P.superclass.name, p == p, p == new P(1)]'
[
  true,
  @P,
  @Object,
  true,
  false
]
```

### Output forms

The [`debug` format](../formats/debug.md) a program writes with writes an
object of a class as any object, by the name of its `iota`, which is its
class's: `#object(Point)`. Its state is the object's own, and no program
sees it. A host's own rendering of the results it is given, as tooling, shows
the state too, as a record of the instance variables (those holding `void`
left out): the value [`flan --eval`](../flan-cmd/README.md) prints, and
what [`fvi`](../fvi/README.md) writes in the `debug` format.

```
$ flan --eval 'class P { const x; const y = 2; constructor(x) {} }; => new P(1)'
#object(P) {
  x: 1,
  y: 2
}
```

A host renders a class with static variables the same way, with its static
variables as its state: `#object(Point) { ORIGIN: ... }`.

FVAL1 and FVJ1 write no object, and so none of a class's.

## Doc comments

A [doc comment](./doc-comments.md) may stand before a class statement where
it may stand before a function statement, and in a class's body, before an
instance or static variable, a method or static method, or a helper or static
helper function (before its `static`), and before a parameter of the
constructor, a method, or a function, as before any function's parameter.
None stands before the constructor itself, or before a static block.

```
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

  constructor(x, y) {}
}
```

## The AST

A class statement is a [`Class`](./ast.md#class) node, among its block's `funcs`
as a function statement is. On each side, initializers are sugar for assignments
in that side's constructor. The making of an object is one function in it, its
`instanceConstructor`, whose body is each instance variable's initializer, as an
assignment of the variable, in the order of the declarations, then the body of
`constructor`; so `const x = 1` and `const x` with `constructor() { x = 1 }`
make the same node. Its static initialization is one function in it, its
`staticConstructor`, in which each static variable's initializer is an
assignment of the variable and each static block a block, in the order of the
class's text; so `static const k = 1` and `static const k` with `static { k = 1
}` make the same node. An AST read as data (with the `flanCode` format's [AST
reading](./ast.md#asts-from-data)) is checked for the rules above as a program's
text is, each broken rule an error at its path, except the rule that an
initializer uses no instance variable which the constructor assigns: the AST
has no initializers as such, and its constructor's parameters are bound before
its body's statements.

## Errors

Each rule above which a class's text breaks is a syntax error, at where it
is broken. The first nine below are found as the class is read; the rest
are found of the whole parsed class, after the [results which go
nowhere](./blocks.md#errors) are, and are what the [AST
reader](./errors.md#flan-ast-errors) reports of a class given as data too.

* ``Cannot use `this` except in a class's constructor, methods, helper
  functions, and static members.`` -- `this` anywhere else, an instance
  variable's initializer included. Located at the word.
* ``Cannot use `class` except to begin a class statement or
  `class.<name>`.``, ``Cannot use `final` except to begin a class
  statement.``, ``Cannot use `public` except to begin a method in a class's
  body.``, and ``Cannot use `static` except to begin a static member in a
  class's body.`` -- the word where an expression is read. Located at the
  word.
* ``Cannot use `class.<name>` outside a class's body.`` -- a [class-side
  reference](#class-side-references) anywhere but in a class's
  body. Located at the word `class`.
* ``Cannot assign to `class.<name>`.`` -- an assignment to a class-side
  reference, which is a getter call. Located at the word `class`.
* ``Cannot use `static` after `<word>`: it comes first, as in `static
  <word>`.`` -- `public static`, `const static`, or `fn static`. Located
  at `static`.
* ``Cannot define a class's constructor twice.`` -- a second
  `constructor`. Located at it.
* ``Cannot use `return` in a constructor.`` -- a `return` in the
  constructor's body (not counting the functions inside it). Located at
  the word `constructor`.
* ``Cannot use `return` in a static block.`` -- a `return` in a [static
  block](#static-blocks) (not counting the functions inside
  it). Located at the block's `static`.
* ``Cannot declare `<name>` twice.`` (the
  [declaration](./declarations.md) error) -- two instance variables, or an
  instance variable and a helper function, or two helper functions, of one
  name; or a class's name declared twice in its scope. Located at the
  second.
* ``Cannot assign to parameter `<name>`.`` -- an assignment in the
  constructor to a parameter which is an instance variable (which the
  argument has assigned).
* ``Cannot define method `<name>` twice.``, ``Cannot name method `<name>`
  like an instance variable.``, ``Cannot define method `<name>`: every
  object has a method of that name.``, and ``Cannot name helper function
  `<name>` like an instance variable.`` -- a method's or a helper
  function's name. Located at the method or function. A name which is not
  an identifier is written as the string literal that names it
  (``Cannot define method `"get class"`: …``).
* ``Cannot define getter `<name>` with parameters: a getter call passes
  none.``, ``Cannot define method `<name>`: it is a class's own method, not
  an object's.`` (`op new`, `op instanceof from`, `op as from`), ``Cannot
  define method `<name>`: no operator a class may define for its objects
  calls it.``, and ``Cannot define method `<name>` with these parameters:
  its operator passes <count>.`` -- a method named for a getter or an
  operator (see [getters and
  operators](#getters-and-operators)) which breaks that kind's
  rules. Located at the method.
* ``Cannot use `<name>` in an instance variable's initializer: the
  constructor has a parameter of that name.`` -- an initializer's use of a
  name which a parameter of the constructor declares and which is not an
  instance variable (the initializer is an assignment at the start of the
  constructor's body, where the name would refer to the parameter).
  Located at the use.
* ``Cannot use instance variable `<name>` in an initializer: only the
  constructor assigns it.`` -- an initializer's use (directly, or in a
  function inside it) of an instance variable which a parameter of the
  constructor assigns. An initializer uses only the instance variables
  whose initializers come before it in the text. A rule of the text alone:
  an AST read as data may have the assignment an initializer becomes use
  such a variable, since the constructor's parameters are bound before its
  body's statements. Located at the use.
* ``Cannot assign to instance variable `<name>` outside the
  constructor.`` -- an assignment of an instance variable in a method or a
  helper function. Located at the assignment.
* ``Instance variable `<name>` has no initializer, and no constructor
  assigns it.`` -- an instance variable without an initializer which no
  parameter or assignment of the constructor assigns, or a class with no
  constructor. Located at the class statement.
* ``Cannot bind instance variable `<name>` to an optional parameter:
  declare it `const ?<name>`.`` -- a constructor's optional parameter
  named like an instance variable which may not hold `void`. Located at
  the constructor.
* ``Cannot declare `<name>` in the constructor: it is an instance
  variable's name.`` -- a declaration in the constructor (a `const`, a
  `let`, or a function statement) of an instance variable's name.
* ``Cannot assign instance variable `<name>` twice.`` -- an assignment in
  the constructor (an initializer included) of an instance variable which
  its parameter, its initializer, or an assignment before it (on some
  path) has assigned. Located at the assignment.
* ``Cannot assign instance variable `<name>` here: a constructor assigns
  one only in a statement of its body, or of a block of an `if` there.``
  -- an assignment of an instance variable in the constructor anywhere
  else: in a loop, a `try`, a named block, an expression, or a function.
  Located at the assignment.
* ``Instance variable `<name>` is not assigned on every path through the
  constructor.`` -- a path through the constructor which reaches its end
  without assigning it. Located at the constructor.
* ``Cannot use `this` before every instance variable is assigned.``,
  ``Cannot use helper function `<name>` before every instance variable is
  assigned.``, and ``Cannot use instance variable `<name>` before it is
  assigned.`` -- a use in the constructor (a function inside it included)
  which comes before what it needs is assigned, on some path. Located at
  the use.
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
  block assigns. Located at the class.
* ``Static variable `<name>` is not assigned on every path through the
  static blocks.`` -- one which a static block assigns on some paths
  through the class's static initialization but not all (see [static
  blocks](#static-blocks)). Located at the static
  initialization.
* ``Cannot assign static variable `<name>` twice.`` -- a second assignment
  of a static variable on a path, which includes an assignment of one which
  has an initializer. Located at the assignment.
* ``Cannot assign static variable `<name>` here: a static block assigns one
  only in a statement of its body, or of a block of an `if` there.`` -- an
  assignment of a static variable in a static block's loop, `try`, named
  block, expression, or function. Located at the assignment.
* ``Cannot declare `<name>` in a static block: it is a static variable's
  name.`` -- a declaration in a static block (not counting the functions
  inside it) of a static variable's name. Located at the block declaring it.
* ``Cannot use static variable `<name>` before it is assigned.`` -- an
  initializer or a static block reading a static variable, by its name or
  through a reference to the class, before the static initialization
  assigns it. Located at the use.
* ``Cannot use instance variable `<name>` in the class's static code.``,
  ``Cannot use helper function `<name>` in the class's static code.``,
  ``Cannot use static variable `<name>` outside the class's static
  code.``, and ``Cannot use static helper function `<name>` outside the
  class's static code.`` -- one side of a class's code naming a member of
  the other's (see [static members](#static-members)). Located
  at the use.
* ``Cannot assign to static variable `<name>` outside a static block.`` --
  an assignment of a static variable in the class's other code. Located at
  the assignment.
* ``Cannot use `class.<name>` in the class's static code.`` -- a
  [class-side reference](#class-side-references) in the
  class's static code, which names its members otherwise. Located at the
  use.
* ``Cannot use `<target>.<name>`: class `<class>` has no static method,
  static variable, or static helper function `<name>`.`` -- a class-side
  reference, or a getter call or method call on the class's name inside
  its body, which reaches no method of the class object and no static
  variable or static helper function (see [class-side
  references](#class-side-references)); _target_ is `class`
  or the class's name. Located at the use.
* ``Cannot use `class` except to begin a class statement or
  `class.<name>`.`` -- the AST reader's too, for a `VarRef` of `class`
  which is not the `target` of a `Call` or an `Apply`. Located at the
  reference.

```
$ flan --eval 'class A { const x; constructor(a) { if (a) { x = 1 } } }'
program:1:20: Instance variable `x` is not assigned on every path through the constructor.

$ flan --eval 'class A { const x; public x() => x }'
program:1:20: Cannot name method `x` like an instance variable.
```

## Not yet

These are to come: a shorter way to write getters and operator methods,
subclasses (`extends` and `super`), instance and static variables which
change (`let`), and a written form for an object of a class through a
codec.
