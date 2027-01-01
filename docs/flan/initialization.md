Initialization
==============

This page collects the rules for how an object of a user-defined class, and
a user-defined class itself, are initialized: what runs, in what order,
what each piece of that code may use, and when the object or class is
**ready**. Most classes are not affected by these rules, which matter for a
class whose initialization does more than assign its variables. They are stated
here, and the [classes](./classes.md) page summarizes them where it describes
each member.

The rules follow the project's [motto](./README.md#the-motto), "death before
confusion": an object or class which is not yet whole is
never used as if it were. What the parser can rule out from the text, it rules
out, as a syntax error. What can be known only at run time is an error which
ends the run: a use of an object or class before it is ready, or of a class's
variable before it is assigned. So no program acts on half-made state.

## Instance initialization

### Order

`new C(args)` makes one object, with the instance variables of every class
from the topmost one defined by a class statement down to `C`, each holding
nothing yet, and then runs `C`'s construction on it:

1. The constructor's declared arguments are bound to the values passed.
2. The instance variables named like constructor arguments are bound from
   them (see [the constructor](./classes.md#the-constructor)), but for those
   with a guard, each of which is bound where its declaration comes in the next
   step.
3. The instance variables' initializers, and the [member
   classes](#member-classes), in the order of the class's text.
4. The constructor's own body. Its <code>super(<i>args</i>)</code> runs the
   superclass's construction (steps 1 to 4 of the superclass) on the same
   object, where the body has it. A constructor whose body calls no
   `super(...)` calls `super()`, with no arguments, before its body, after
   the initializers. A class with no `constructor` has one which takes any
   arguments and passes them all to `super(...)`, after the initializers.
   For `Object`, `super(...)` takes no arguments and does nothing.

When `C`'s construction returns, the object is [ready](#readiness), and
`new` gives it.

```console
$ flan
> let log = []
> fn note(x :: Symbol) :: Symbol { log = [...log, x]; return x }
> class A {
|   unused const a = note(@a)
|   constructor() { note(@aBody) }
| }
> class B extends A {
|   unused const b = note(@b)
|   constructor() {
|     note(@bBody)
|     super()
|     note(@bAfter)
|   }
| }
> const obj = new B()
> log
[
  @b,
  @bBody,
  @a,
  @aBody,
  @bAfter
]
```

### Definite assignment

Every `const` instance variable is assigned exactly once when the object is
made, and every `let` one at least once; neither ever holds `void` unless
declared with `?`. One with an initializer is assigned by it; any other is
assigned by the constructor's body, on every path through it. The parser
checks this. Java checks a `final` field which has no initializer in a similar
way (_The Java Language Specification_, [chapter
16](https://docs.oracle.com/javase/specs/jls/se21/html/jls-16.html), "Definite
Assignment"), but Flan allows an assignment in fewer places: Java allows one in
a `try` and within an expression. The rules are:

* An assignment of an instance variable is a statement of the
  constructor's body, or of a block of an `if` there (and so on); never in
  a loop, a `try`, a named block, an expression, or a function. A `let` one,
  once assigned on every path so far, may be assigned again anywhere in the
  constructor's code.
* An `if` without an `else`, or one whose blocks assign different instance
  variables, leaves those it does not assign on every path unassigned.
* A `return` ends a path, so every instance variable is assigned by then. A path
  which ends in a `throw` makes no object, and need not assign any.
* Where a block of an `if` [cannot complete
  normally](./blocks.md#statements-which-cannot-complete-normally), as when it
  ends with a `return`, what comes after the `if` is reached only by way of the
  other block. So these two are the same to the parser, in what they assign and
  in whether they are errors:

  ```scala
  if (z) { x = 1; return }
  x = 2
  ```

  ```scala
  if (z) { x = 1 } else { x = 2 }
  ```

* A `const` variable with an initializer is assigned by nothing else; a
  second assignment of one is an error.
* The constructor's code may read an instance variable only after it is
  assigned. That is so in its body, in an initializer, and in a function made in
  either, even though such a function could run later.
* An instance variable's [guard](./classes.md#instance-variables) is evaluated
  where the variable's declaration stands among the initializers, and may name
  what an initializer there may. So it may name an earlier instance variable
  with an initializer. It may not name one which is assigned later or only by
  the constructor, nor a helper function or a member class.

### Initializers

An initializer may use what is in scope around the class statement, and the
instance variables whose initializers come before it in the text. There are two
things which it may not use, and which a member's guard may not use either:

* An instance variable which the constructor assigns, by an argument or in its
  body, even one which is declared before the initializer.
* A name which the constructor declares as an argument and which is not an
  instance variable's. The initializer runs in the constructor's body, where
  that name would refer to the argument.

These two rules are only for text. In an AST read as data, the arguments are
bound before the assignments which the initializers become. So there, one of
those assignments (or a member's guard) may use an instance variable which an
argument assigns (one with a guard, only after its declaration).

### Helper functions and member classes

A helper function's code, and a member class's, reads the instance variables
without going through the object. So the constructor's code (its body, the
initializers, and the functions made in either) may use a helper function or a
member class only once every instance variable is assigned.

### Member classes

The constructor makes each [member class](./classes.md#member-classes) where the
text has it, among the initializers. What runs as it is made, its superclass
expression and its static initialization, is the constructor's code, under the
rules above: it reads only the instance variables assigned before it, and uses a
helper function, a member class (itself included), or a static helper function
of its own only once every other instance variable is assigned. Its superclass
expression may name a member class made before it at any time, since making a
subclass runs none of the superclass's code. No name in a member class's code
may be that of an argument of the constructor, since the class is made in the
constructor's scope, where the name would refer to the argument. The rest of the
member class's own code, that of its objects, its static methods, and its static
helper functions, may use each of the object's instance variables and helper
functions which is [in scope](./classes.md#the-order-of-members). It mostly runs
after the constructor has assigned them all; for when it doesn't, see [uses
before assignment](#uses-before-assignment).

A class which is made in a member class's static initialization, such as a
static member class of it, is ready, and may be used, while the member class is
still being made. So _all_ of its code is held to the rules above, that of its
methods included, and may use only what they let the member class's static
initialization use:

```console
$ flan --eval 'class Outer {
  const n
  class Middle {
    static class Inner { static public get() => n }
    static { Inner.get() }
  }
  constructor() { n = 1 }
}'
(program):4:49: Cannot use instance variable `n` before it is assigned.
```

### Uses before assignment

Static initialization can run a member class's own code while the constructor is
still at work. It can do so with `new (this)()`, for instance, or with
`this.superclass` in the static initialization of a subclass, or by passing
either class to other code. If that code, or a helper function which it
calls, reads an instance variable which isn't assigned yet, whether or not the
read is marked with `?`, it's an error which **ends the run**, as a use of an
object before it is [ready](#readiness) is: ``Cannot use instance variable
`<name>` before it is assigned.``, whose problem is
[`VariableNotAssigned`](./errors.md#variablenotassigned). For a member class
which isn't made yet, it is ``Cannot use member class `<name>` before it is
made.``

Nor may such code assign a `let` variable which isn't assigned yet, since only
the constructor gives a variable its first value. That's an error of the same
problem: ``Cannot assign instance variable `<name>` before it is
initialized.`` A compound assignment, such as `x += 1`, reads the variable
first, and so has the read's error.

A variable which may hold `void`, and was assigned it, is assigned. One with a
guard is assigned once the guard has accepted its value, which for a value from
an argument of the constructor's is where the variable's declaration stands.

The same is so of a static member class's code and the static variables of the
class around it. A guard of a static helper function which names a static
variable reads it, at the latest as the function is called.

In a program's text, a member class uses only variables which are declared
[before it](./classes.md#the-order-of-members). So this can happen only with a
variable which has no initializer, or with a member class.

```console
$ flan --eval 'class Outer {
  const n
  class Middle {
    public get() => n
    static { new (this)().get() }
  }
  constructor() { n = 1 }
  public all() => [Middle, n]
}
new Outer()'
(program):4:21: Cannot use instance variable `n` before it is assigned.
```

### Readiness

An object is **ready** once its construction is complete: when `new`
returns it, after its own class's construction and every superclass's have
run. Before then, the constructor's code, its initializers included, may refer
to `this` anywhere: store it, pass it, capture it in a function, which may use
the object once it is ready. What it may not do yet is use the object:

* A call of one of the object's methods (a getter included), or of
  <code>super.<i>name</i></code> on it, before it is ready is an error which
  **ends the run**: no `catch` catches it, and no `finally` runs (see
  [errors which end the run](./errors.md#errors-which-end-the-run)). The
  error is ``Cannot use an object of class `<class>` before its
  construction is complete.``, whose problem is
  [`ObjectNotReady`](./errors.md#objectnotready).
* An object whose construction fails, by a `throw`, is never ready.
* A reference to an object which is not ready may still be stored and passed,
  and it may be compared (`==`, `:==:`, `<=>`, and the rest). What every object
  has works on it too: `.class`, `.iota`, `.hash()`, and `instanceof`. `op as`
  is not one of these, since a class may define it.

So a superclass's constructor never runs a subclass's method on a
half-made object, which could read state the subclass had not yet assigned
and quietly give a wrong result. The error cannot be caught, because a reference
to an object which is not ready may outlive a construction which failed, and
code which is given an object should not have to guard against that.

Work which needs the whole object, such as calling its methods, goes in a
static method which calls `new` and then works with the result:

```console
$ flan
> class Account {
|   const owner
|   const balance
|
|   constructor(owner :: Symbol, balance :: Int) {}
|
|   static public opened(owner :: Symbol) :: Account {
|     const a = new Account(owner, 0)
|     a.audit()
|     return a
|   }
|
|   public audit() :: String => `${owner} has ${balance}`
| }
> Account.opened(@ann).audit()
"@ann has 0"
```

## Class initialization

A class is the one object of its metaclass, and it is made as any object
is: it has a **part** of each class from the topmost one defined by a class
statement down to its own, as an object of it has, and each part holds
that class's static variables, static helper functions, and static member
classes. So each class has its own copies of the static variables of the
classes over it, initialized by their static constructors.

### Order

A class statement is evaluated as part of its run of function and class
statements (see [functions](./functions.md#function-statements)), in these
steps:

1. The run's classes are made, in the order of the text. Each class's superclass
   expression is evaluated as the class is made, in the scope as it is then, so
   a superclass from the same run comes before its subclass.
2. Once the run's names are all bound, each class's parts are made: each part's
   static helper functions are bound, and the class's static methods are found
   through them.
3. Each class's static initialization runs, class by class, in the order of the
   run.

A class expression is evaluated where it stands, and its static initialization
runs at once.

A class's **static constructor** is its static variables' initializers and its
[static member classes](#static-member-classes), in the order of the class's
text, followed by its [static block](./classes.md#static-block) if it has one.
Making a class `C` runs the static constructor of each class over it on its
part of `C`, from the topmost down, then its own, each with `this` the class
`C`, as `new` runs each class's constructor on its part of an object. When
the last returns, `C` is [ready](#class-readiness).

```console
$ flan
> let log = []
> class A {
|   static const TAG = this.name
|   static { log = [...log, `A for ${TAG}`] }
| }
> class B extends A {
|   static { log = [...log, `B for ${this.name}`] }
| }
> log
[
  "A for @A",
  "A for @B",
  "B for @B"
]
```

A static method inherited from a class over `C`, and `super.<name>` in
static code run for `C`, run in `C`'s part of the class which defines them,
with `this` the class `C`. A reference to a class's private static state
(see [class-side references](./classes.md#class-side-references)) reads the
part of the class whose code it is in: in that class's static code, the part
of the class the code runs for; in its objects' code, the part of the
object's class.

**This
[differs](./differences-from-javascript.md#each-class-has-its-own-copy-of-its-superclasses-static-variables)
from JavaScript and Java,** where a static variable belongs to the class which
declares it, one variable shared by its subclasses. In Flan each class has its
own copy, made by the static constructors of the classes over it, which is
useful in itself. What should exist only once for a whole hierarchy can be
declared outside the class:

```console
$ flan
> let made = 0
> class Shape {
|   constructor() { made += 1 }
|   static public made() :: Int => made
| }
> class Square extends Shape {}
> const shape = new Shape()
> const square = new Square()
> Shape.made()
2
> Square.made()
2
```

### Static definite assignment

Every `static const` variable is assigned exactly once by the static
constructor, and every `static let` one at least once, by its initializer or on
every path through the static block (to its end or to a `return`). The rules are
the same as for an instance variable's assignments in the constructor. All
static initializers and static member classes run first, in the order of the
text, and then the static block. The static block comes after the declaration of
each static variable it assigns or reads (see [the order of
members](./classes.md#the-order-of-members)).

The static constructor may read a static variable only after it is assigned,
whether by its bare name or through the class's name (`Point.UNIT`). So a static
initializer cannot read a static variable that the static block assigns, since
every static initializer runs before the static block. (Move such an initializer
into the static block.)

A static variable's [guard](./classes.md#static-variables) is evaluated where
the variable's declaration stands in static initialization, and may name what a
static initializer there may. It may not name the variable itself, a later or
unassigned static variable, a static helper function, or a static member class.

A static helper function's code, and a static member class's, reads the static
variables without going through the class. So the static constructor may use a
static helper function or a static member class only once every static variable
is assigned.

```console
$ flan
> class P {
|   static const K = 1
|   static fn h() :: Int => K
|   static const J = h()
| }
(entry #1):4:20: Cannot use static helper function `h` before every static variable is assigned.
```

### Static member classes

The static constructor makes each [static member
class](./classes.md#member-classes) where the text has it, among the static
variables' initializers, before the static block, in each class's part, so each
class has its own. What runs as one is made, its superclass expression and
its static initialization, is the static constructor's code, under the rules
above: it reads only the static variables assigned before it, and uses a
static helper function or a static member class (itself included) only once
every other static variable is assigned. Its superclass expression may name
a static member class made before it at any time. The rest of its own code may
use any of them, and the code of a class which its static initialization makes
is held to those rules too, all as for [member classes](#member-classes).

### Class readiness

A class is **ready** once its static initialization is complete, when the
last of its parts' static constructors returns; every built-in class is
ready. Before then:

* A call of one of its static methods (`super.<name>` in its static code
  included), or a read of its private static state from outside its own
  static code (a [class-side reference](./classes.md#class-side-references),
  `class.x`, or the class's name, in its objects' code or a class's inside
  it), is an error which ends the run, as for an object, whether or not
  that static variable is assigned yet: ``Cannot use class `<class>`
  before its initialization is complete.``, problem
  [`ObjectNotReady`](./errors.md#objectnotready) with `static` `true`.
* The methods every class has work: `op new` (so `new C(...)` in `C`'s own
  static initialization makes an object), `op instanceof from`, `.accepts()`,
  `.assertAccepts()`, `.name`, and `.superclass`, and the methods every value
  has, but for `op as`. If one of these runs code which uses the class's static
  methods or state, such as a constructor which calls a static method, that is
  the error above.
* A class whose static initialization fails, by a `throw`, is never ready.

```console
$ flan
> class Point {
|   const x
|   constructor(x :: Int) {}
|   static const ORIGIN = new Point(0)
|   static public origin() :: Point => ORIGIN
|   public getX() :: Int => x
| }
> Point.origin().getX()
0
> class Counter {
|   static const FIRST = this.start()
|   static public start() :: Int => 1
|   static public first() :: Int => FIRST
| }
(entry #3):2:24-35: Cannot use class `Counter` before its initialization is complete.
Note: Checkpoint restored from before this entry.
```

## Errors

The parser finds these errors, which the [classes](./classes.md#errors) page
describes:

* ``Instance variable `<name>` has no initializer, and no constructor
  assigns it.``, ``Instance variable `<name>` is not assigned on every path
  through the constructor.``, and ``Cannot assign instance variable
  `<name>` twice.``: [definite assignment](#definite-assignment).
* ``Cannot use instance variable `<name>` before it is assigned.``, and
  ``Cannot use instance variable `<name>` in an initializer: only the
  constructor assigns it.`` (or ``in a guard``):
  [reads](#definite-assignment) and [initializers](#initializers).
* ``Cannot use helper function `<name>` before every instance variable is
  assigned.``, and the same of a member class: [helper functions and member
  classes](#helper-functions-and-member-classes).
* ``Static variable `<name>` has no initializer, and no static block
  assigns it.``, ``Static variable `<name>` is not assigned on every path
  through the static block.``, ``Cannot use static variable `<name>`
  before it is assigned.``, and ``Cannot use static helper function
  `<name>` before every static variable is assigned.`` (or static member
  class): [static definite assignment](#static-definite-assignment).
* ``Static member class `<name>` is not made by the static constructor.``
  and ``Static member class `<name>` is not made on every path through the
  static constructor.`` (only an AST read as data can have these): [static
  member classes](#static-member-classes).

These errors end the run (see [errors which end the
run](./errors.md#errors-which-end-the-run)):

* ``Cannot use an object of class `<class>` before its construction is
  complete.``, and ``Cannot use class `<class>` before its initialization
  is complete.``: [readiness](#readiness) and [class
  readiness](#class-readiness).
* ``Cannot use instance variable `<name>` before it is assigned.`` (or ``static
  variable``), and ``Cannot use member class `<name>` before it is
  made.`` (or ``static member class``); and ``Cannot assign instance variable
  `<name>` before it is initialized.`` (or ``static variable``): [uses before
  assignment](#uses-before-assignment).
