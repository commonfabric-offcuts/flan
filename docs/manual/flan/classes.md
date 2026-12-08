Classes
=======

A **class statement** defines a class: a [class](../runtime/class.md) whose
objects a program makes with [`new`](./expressions.md#construction-new),
each with state of its own (its **instance variables**) and methods which
operate on that state. An object's instance variables are its own: only its
class's code names them, and other code reaches the object only through its
methods.

```
class <name> {
  <member>
  ...
}
final class <name> { ... }
```

Each member is on a line of its own, or ended by a `;`, and is one of:

* An **instance variable**, `const <name>` or `const ?<name>`, with an
  optional initializer, `= <expression>`.
* The **constructor**, `constructor(<params>) <block>`, at most one.
* A **public method**, `public <name>(<params>) <block>`, or `=>` and an
  expression in place of the block. Its name is an identifier, or a string
  literal for one which is not, as a method call names a method: that is how
  a class defines a getter (`public "get size"()`) or an operator's method
  (`public "op +"(other)`).
* A **helper function**, `fn <name>(<params>) <block>`, or `=>` and an
  expression in place of the block.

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

The words `class`, `final`, `public`, and `this` are reserved. The word
`constructor` is not: it begins the constructor only in a class's body,
directly followed by a `(`.

## Instance variables

An instance variable is declared by a `const` at the top level of the
class's body: `const x`, or `const x = <expression>` with an initializer.
`const ?x` declares one which may hold `void`, as a `const ?` declaration's
variable may. The instance variables a class declares are its metadata,
fixed by its text: each of its objects has the same ones, in the order
declared.

In the class's code (its constructor, its methods, and its helper
functions, and the functions inside them), an instance variable is named by
its bare name, and is the object's own: a method of `p` reading `x` reads
`p`'s `x`. A name declared nearer, such as a method's parameter, hides it,
as a nearer declaration hides any variable.

An initializer is evaluated as the object is made, before the constructor
runs, in the order the instance variables are declared. It may use what is
in scope around the class statement, and the instance variables declared
before it which have initializers; not `this`, a helper function, or an
instance variable without an initializer.

Every instance variable is assigned exactly once, when the object is made,
and never changes after:

* One with an initializer is assigned by it, and by nothing else.
* One without is assigned by the constructor, on every path through it
  (see [the constructor](#the-constructor)).

A class with an instance variable without an initializer has a
constructor. A method or a helper function never assigns an instance
variable.

## The constructor

The constructor is what `new` runs on a fresh object, to assign the
instance variables which have no initializer. It is written as a
function is, with `constructor` in place of `fn` and its name; it has no
name, and is no method: nothing names it but `new`.

A parameter of the constructor named like an instance variable without an
initializer **is** that instance variable: the argument in its place
assigns it, and nothing else in the constructor does.
`constructor(x, y) {}` makes a `Point` of its arguments. A parameter named
like an instance variable with an initializer is a syntax error; an
optional one (`?x`, or a keyword parameter `x: ?x`) is that only for an
instance variable declared `const ?x`. Any other parameter is the
constructor's own, as a function's is, and no other declaration in the
constructor has an instance variable's name.

The constructor's body assigns each other instance variable without an
initializer with an assignment, `<name> = <expression>`, exactly once on
every path through it: which the parser checks, as Java checks a `final`
field. An assignment of an instance variable is a statement of the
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

A public method, `public <name>(<params>) <body>`, is what the class's
objects answer to by name: `p.plus(q)` calls `p`'s `plus`. Its parameters
and body are a function's; in its body, the object's instance variables and
helper functions are in scope by name, and `this` is the object. A method's
name is not a variable: inside the class, a method is called on `this`,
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

* A **getter**, a method named `get <name>`: `p.size` calls `p`'s method
  `get size`, as for any value. A getter takes no parameters, since a getter
  call passes none.
* An **operator's method**, named `op <operator>`, which the operator calls
  on its left (or only) operand, as for any value: `op +`, `op -`, `op *`,
  `op /`, `op %`, `op **`, `op <<`, `op >>`, `op &`, `op ^`, `op |`, `op !`,
  and `op ~`; `op []` and `op ?[]` for the bracket forms, `op [..]` and
  `op [..!]` for the slice forms, `op ()` for a call of the object, and
  `op as` for the value's side of
  [`as`](./operators.md#the-coercion-operator-as). Where the operator passes
  a fixed number of arguments, the method takes that many positional
  parameters: one for a binary operator and for `op as`, none for `op !` and
  `op ~`, and none or one for `op +` and `op -`, which are both prefix and
  binary operators.

The comparisons and the other methods every object has are fixed (they are
found first), and a class's own methods (`op new`, `op instanceof from`,
`op as from`) are not an object's, so a class defines none of those; nor an
`op` name no operator calls.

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

A helper function, `fn <name>(<params>) <body>`, is a function of the
class's code: its constructor, methods, and helper functions call it by
name. It is made for each object, as its methods are, with the object's
instance variables, its other helper functions, and `this` in scope, and
is a function like any other: a method may return it, or pass it on, and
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
functions inside them, `this` is the object whose code is running. It is
lexical, as any variable is: a function made inside a method, and called
later, has the same `this`. Anywhere else, including an instance variable's
initializer, `this` is a syntax error.

## Objects

`new <class>(<args>)` calls the class's `op new`, which makes a fresh
object with an `iota` of its own named the class's name, assigns its
instance variables (their initializers, then the constructor), and gives
it. A class with no constructor takes no arguments.

An object of a class is an [object](../runtime/object.md): it is compared,
ordered, and hashed by identity, equal only to itself. It has the
universal methods, and its class's public methods. `.class` is its class,
`<object> instanceof <class>` is `true` of its class and `Object`, and a
class's `.name` is its name (`@Point`) and `.superclass` is `Object`.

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

FVAL1 and FVJ1 write no object, and so none of a class's.

## Doc comments

A [doc comment](./doc-comments.md) may stand before a class statement where
it may stand before a function statement, and in a class's body, before an
instance variable, a method, or a helper function, and before a parameter
of the constructor, a method, or a helper function, as before any
function's parameter. None stands before the constructor itself.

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

A class statement is a [`Class`](./ast.md#class) node, among its block's
`funcs` as a function statement is. An AST read as data (with the
`flanCode` format's [AST reading](./ast.md#asts-from-data)) is checked for
the rules above as a program's text is, each broken rule an error at its
path.

## Errors

Each rule above which a class's text breaks is a syntax error, at where it
is broken:

* ``Cannot use `this` except in a class's constructor, methods, and helper
  functions.``
* ``Cannot use `<word>` except to begin a class statement.``, for `class`
  and `final` in an expression; and for `public`, ``… except to begin a
  method in a class's body.``
* ``Cannot define a class's constructor twice.``
* ``Cannot use `return` in a constructor.``
* ``Cannot define method `<name>` twice.``
* ``Cannot name method `<name>` like an instance variable.``
* ``Cannot define method `<name>`: every object has a method of that
  name.``
* ``Cannot define getter `<name>` with parameters: a getter call passes
  none.``
* ``Cannot define method `<name>`: it is a class's own method, not an
  object's.`` (`op new`, `op instanceof from`, `op as from`)
* ``Cannot define method `<name>`: no operator a class may define for its
  objects calls it.`` (an `op` name not listed above)
* ``Cannot define method `<name>` with these parameters: its operator passes
  <count>.``, the count being `none`, `1 argument, positionally`, or `none
  or 1 argument, positionally`.
* ``Cannot name helper function `<name>` like an instance variable.``
* ``Cannot use `this` in an instance variable's initializer.`` (in an AST
  read as data; in text, `this` there is the first error above)
* ``Cannot use helper function `<name>` in an instance variable's
  initializer.``
* ``Cannot use instance variable `<name>` in an initializer before it has a
  value.``
* ``Cannot assign to instance variable `<name>` outside the constructor.``
* ``Instance variable `<name>` has no initializer, and no constructor
  assigns it.``
* ``Cannot name constructor parameter `<name>` like an instance variable
  with an initializer.``
* ``Cannot bind instance variable `<name>` to an optional parameter:
  declare it `const ?<name>`.``
* ``Instance variable `<name>` is not assigned on every path through the
  constructor.``
* ``Cannot declare `<name>` in the constructor: it is an instance
  variable's name.``
* ``Cannot assign instance variable `<name>`, which has an initializer.``
* ``Cannot assign instance variable `<name>` twice.``
* ``Cannot assign instance variable `<name>` here: a constructor assigns
  one only in a statement of its body, or of a block of an `if` there.``
* ``Cannot use `this` before every instance variable is assigned.``
* ``Cannot use helper function `<name>` before every instance variable is
  assigned.``
* ``Cannot use instance variable `<name>` before it is assigned.``

```
$ flan --eval 'class A { const x; constructor(a) { if (a) { x = 1 } } }'
program:1:20: Instance variable `x` is not assigned on every path through the constructor.

$ flan --eval 'class A { const x; public x() => x }'
program:1:20: Cannot name method `x` like an instance variable.
```

## Not yet

These are to come: a shorter way to write getters and operator methods,
class-side (`static`) methods, subclasses (`extends` and `super`), instance
variables which change (`let`), and a written form for an object of a class
through a codec.
