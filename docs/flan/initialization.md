Initialization
==============

This page collects the rules for how an object of a user-defined class, and
a user-defined class itself, are initialized: what runs, in what order,
what each piece of that code may use, and when the object or class is
**ready**. Most code meets none of these rules; they matter for a class
whose initialization does more than assign its variables. They are stated
here, and the [classes](./classes.md) page summarizes them where it
describes each member.

The rules follow the project's [motto](./README.md#the-motto), "death before
confusion": an object or class which is not yet whole is
never used as if it were. What the parser can rule out from the text, it rules
out, as a syntax error. What only running can show, a use of an object or class
before it is ready, or of a class's variable before it is assigned, ends the
run, rather than letting a program act on half-made state.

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
  normally](#statements-which-cannot-complete-normally), as when it ends with a
  `return`, what comes after the `if` is reached only by way of the other
  block. So these two are the same to the parser, in what they assign and in
  whether they are errors:

  ```scala
  if (z) { x = 1; return }
  x = 2
  ```

  ```scala
  if (z) { x = 1 } else { x = 2 }
  ```

* A `const` variable with an initializer is assigned by nothing else; a
  second assignment of one is an error.
* The constructor's code reads an instance variable only once it is
  assigned: not in its body, not in an initializer, and not in a function
  made in either, which could run later.
* An instance variable (`const` or `let`) with a
  [guard](./classes.md#instance-variables) (`const x :: Guard`,
  `let x :: Guard`) evaluates its guard where its declaration stands in the
  initializer phase (before its initializer, if it has one) and checks every
  non-`void` value when it exists -- right away for an initializer or a
  constructor argument named like it, when the constructor's body assigns it,
  and (for `let`) on every later assignment (a `const` member holds the guard
  only for construction; a guarded `let` member keeps it in its slot). The
  guard name resolves as an initializer at that declaration would (in the class
  body's scope, never shadowed by constructor locals, and never the variable's
  own name), under the same availability rules (so it may name an earlier
  instance variable with an initializer, never one assigned later or only by
  the constructor, a helper function, or a member class).

#### Statements which cannot complete normally

A statement **can complete normally** if the statement after it can run next.
The parser decides that by the form of the code, by rules which are close to
Java's (_The Java Language Specification_, [section
14.22](https://docs.oracle.com/javase/specs/jls/se21/html/jls-14.html#jls-14.22),
"Unreachable Statements"). These cannot complete normally:

* A `return`, a `break`, a `continue`, or a `throw`.
* An `if` with an `else`, where neither block can.
* A `try` whose `finally` cannot; or whose body cannot, and whose `catch`, if it
  has one, cannot either.
* A `while (true)` which no `break` in it can end.
* A block which has a statement that cannot, unless it is a [named
  block](./blocks.md#named-blocks-and-break) which a `break` in it can end.

A `break` in the body or the `catch` of a `try` whose `finally` cannot complete
normally does not end anything, since the `finally` ends the `try` in some other
way first. Where a [`breaker`](./blocks.md#named-blocks-and-break) is used as a
value, it may be called at any time, so it counts as a `break`.

Any other statement can complete normally. The parser looks at no condition but
the word `true` in `while (true)`, so what follows `if (true) { return }` is
taken to be reachable. (Java treats an `if` in the same way. For a `while`, it
looks at any constant expression, such as `1 == 1`.) It does not look for a
`throw` or a `return` within an expression, as in `f(throw p)`.

### Initializers

An initializer (and, in the same way, a member's guard) may use what is in
scope around the class statement and the instance variables whose initializers
come before it in the text. It may not use one which the constructor assigns,
by an argument or in its body, wherever the constructor is written; and it does
not name an argument of the constructor which is not an instance variable, as
in the constructor's body that name would refer to the argument. These two
rules are rules of the text: in an AST read as data, the arguments are bound
before the assignments the initializers become, so an AST may have one of those
assignments (or a member's guard) use an instance variable an argument assigns
(one with a guard, only after its declaration).

### Helper functions and member classes

A helper function's code, and a member class's, reads the instance
variables without going through the object, so the constructor's code
(its body, the initializers, and the functions made in either) uses a
helper function or a member class only once every instance variable is
assigned.

### Member classes

The constructor makes each [member class](./classes.md#member-classes)
where the text has it, among the initializers. What runs as it is made, its
superclass expression and its static initialization, is the constructor's
code, under the rules above: it reads only the instance variables assigned
before it, and uses a helper function, a member class (itself included), or
a static helper function of its own only once every other instance variable
is assigned. Its superclass expression may name a member class made before
it at any time, since making a subclass runs none of the superclass's code.
No name in a member class's code is an argument of the constructor, since
it is made in the constructor's scope. The rest of the member class's own code,
that of its objects, its static methods, and its static helper functions, may
use any of the object's instance variables and helper functions. It mostly runs
after the constructor has assigned them all; for when it doesn't, see [uses
before assignment](#uses-before-assignment).

A class which is made in a member class's static initialization, such as a
static member class of it, is ready, and may be used, while the member class is
still being made. So _all_ of its code is held to the rules above, that of its
methods included, and may use only what they let the member class's static
initialization use:

```console
$ flan --eval 'class Outer {
  class Middle {
    static class Inner { static public get() => n }
    static { Inner.get() }
  }
  const n = 1
}'
(program):3:49: Cannot use instance variable `n` before it is assigned.
```

### Uses before assignment

Static initialization can run a member class's own code while the constructor is
still at work: by `new (this)()`, say, or by `this.superclass` in a subclass's,
or by handing either to other code. If that code, or a helper function which it
calls, reads an instance variable which isn't assigned yet, whether or not the
read is marked with `?`, it's an error which **ends the run**, as a use of an
object before it is [ready](#readiness) is: ``Cannot use instance variable
`<name>` before it is assigned.``, whose problem is
[`VariableNotAssigned`](./errors.md#variablenotassigned). For a member class
which isn't made yet, it is ``Cannot use member class `<name>` before it is
made.``

Nor may such code assign a `let` variable which isn't assigned yet, since only
the constructor gives a variable its first value. That's an error of the same
problem: ``Cannot assign instance variable `<name>` before it is initialized.``
A compound assignment, such as `x += 1`, reads the variable first, and so has the
read's error.

A variable which may hold `void`, and was assigned it, is assigned. One with a
guard is assigned once the guard has accepted its value, which for a value from
an argument of the constructor's is where the variable's declaration stands.

The same goes for a static member class's code and the static variables of the
class around it. A guard of a static helper function which names a static
variable reads it, at the latest as the function is called.

```console
$ flan --eval 'class Outer {
  class Middle {
    public get() => n
    static { new (this)().get() }
  }
  const n = 1
  public all() => [Middle, n]
}
new Outer()'
(program):3:21: Cannot use instance variable `n` before it is assigned.
```

### Readiness

An object is **ready** once its construction is complete: when `new`
returns it, after its own class's construction and every superclass's have
run. Before then, the constructor's code may refer to `this` anywhere:
store it, pass it, capture it in a function. What it may not do is use the
object:

* A call of one of the object's methods (a getter included), or of
  <code>super.<i>name</i></code> on it, before it is ready is an error which
  **ends the run**: no `catch` catches it, and no `finally` runs (see
  [errors which end the run](./errors.md#errors-which-end-the-run)). The
  error is ``Cannot use an object of class `<class>` before its
  construction is complete.``, whose problem is
  [`ObjectNotReady`](./errors.md#objectnotready).
* An object whose construction fails, by a `throw`, is never ready.
* A reference to an object which is not ready may still be compared (`==`,
  `:==:`, `<=>`, and the rest), stored and passed, and asked what every
  object answers: `.class`, `.iota`, `.hash()`, and `instanceof`. `op as` is
  not one of these, since a class may define it.

So a superclass's constructor never runs a subclass's method on a
half-made object, which could read state the subclass had not yet assigned
and quietly give a wrong result. The error is not catchable because a
reference to an object which is not ready may outlive the construction that
failed to finish it, and no code handed an object should have to defend
against that.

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

A class statement is evaluated where its run of function and class
statements is (see [functions](./functions.md#function-statements)): the
run's classes are made in the order of the text, each class's superclass
expression evaluated as the class is made, in the scope as it is then, so a
superclass from the same run comes before its subclass. Once the run's names
are all bound, each class's parts are made (each part's static helper
functions bound, and the class's static methods found through them), and
then, class by class in the order of the run, each class's static
initialization runs. A class expression is evaluated where it stands, its
static initialization running at once.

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

**This [differs](./differences-from-javascript.md#each-class-has-its-own-copy-of-its-superclasses-static-variables)
from JavaScript and Java,** where a static variable belongs
to the class which declares it, one variable shared by its subclasses. In
Flan each class has its own copy, made by the static constructors of the
classes over it: a pattern which is useful in its own right, and anything
which should exist once for a whole hierarchy has a place of its own, the
scope outside the class:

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
constructor, and every `static let` one at least once, by its initializer
or on every path through the static block (to its end or to a `return`), with
the same rules as an instance variable's assignments in the constructor: all
static initializers and static member classes run first in text order, then the
static block, and the static block comes after the declaration of each static
variable it assigns. Because every static initializer runs before the static
block, a static initializer cannot read a static variable that the static block
assigns (move such an initializer into the static block). The static constructor
reads a static variable only once it is assigned, by its bare name or through
the class's name (`Point.UNIT`). A static variable (`static const` or
`static let`) with a [guard](./classes.md#static-variables)
(`static const x :: Guard`, `static let x :: Guard`) evaluates its guard where
its declaration stands in the static initialization phase (before its
initializer if it has one) and checks every non-`void` value when it is assigned
(at the initializer, when the static block assigns it, and for `static let` on
every later assignment by the class's static code), under the same availability
and scoping rules as a static initializer at that declaration (never shadowed by
the static block's locals, and never naming the variable itself, a later or
unassigned static variable, a static helper function, or a static member class).

The static code's own reads of the static variables are those definite
assignment allows. A static helper function's code, and a static member
class's, reads the static variables without going through the class, so
the static constructor uses a static helper function or a static member
class only once every static variable is assigned.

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
  static initialization makes an object), `op instanceof from`,
  `.accepts()`, `.assertAccepts()`, `.name`, and `.superclass`, and the
  methods every value has, but for `op as`. Anything these run which uses the
  class's static methods or state, such as a constructor which calls a static
  method, is refused as above.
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

These errors are ones the parser finds, given here as the
[classes](./classes.md#errors) page lists them:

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
  variable``), and ``Cannot use member class `<name>` before it is made.`` (or
  ``static member class``); and ``Cannot assign instance variable `<name>` before
  it is initialized.`` (or ``static variable``): [uses before
  assignment](#uses-before-assignment).
