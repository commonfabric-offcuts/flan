Runtime library: classes
========================

A **class** is the [object](./object.md) that `.class` yields: every value
is of a class, which says what the value does, as its methods. A class is
itself an object, so it has an [`iota`](./iota.md), is
[equal](../data-model/README.md#equality) only to itself, and is of a class:
its [metaclass](#metaclasses), a class of its own whose one instance it is,
and which is of the class `Class`, the class of classes.

Each data type's values are of one class, `Int` for `int`s and so on, and
an `iota` is of the class `Iota`; an [object](./object.md) is of one of
many classes, and has the type `object`, whatever its class. The
[order](../data-model/README.md#order) of all values goes by class,
objects' included.

## The class tree

```
Any
├── Value     Array, Blob, Boolean, Float, Hash, Int, Message, Null,
│             Pickle, Quant, Record, String, Symbol, Undefined
├── Iota
└── Object    Breaker, Class, Debugger, DebuggerFormat, Error,
              FileSystem, FormatReader, Forwarder, Function, Guard,
              InputStream (RewindableInputStream), Intrinsics,
              OutputStream, StreamMark, Terminal, Vat, Vats
```

* `Any` -- The root: every class is under it, and it has no
  superclass.
* `Value` -- The values without identity, which are
  [compared](./comparison.md) by their contents: the classes of the data
  types are under it. `Value` means "compared by contents", not "pure
  data": a record holding [`stdout`](./streams.md) is a `Value`, of the
  class `Record`, though it contains an identity-bearing object. (A test for
  a value with no identity anywhere in it is to come with the evaluator of
  programs in a vat of their own.)
* `Iota` -- [`iota`s](./iota.md), the
  [identity-bearing](./README.md#identity-bearing-objects) values which are
  identities and nothing more.
* `Object` -- [Objects](./object.md), the identity-bearing values which
  have an `iota` of their own: the classes of objects are under it.

`Value` and `Object` are abstract: no value's class is either of them.
`Any`, `Value`, and `InputStream` are **sealed**: their subclasses are the
built-in classes alone, and a class statement may not extend them (see
[subclasses](../flan/classes.md#subclasses)). A class statement extends
`Object`, or a class under it.

The classes under `Value`, one per data type, each its type's name
capitalized:

* `Array`, `Blob`, `Boolean`, `Float`, `Hash`, `Int`, `Message`, `Null`,
  `Pickle`, `Quant`, `Record`, `String`, `Symbol`, `Undefined` -- The
  classes of the values of [those types](../data-model/README.md). Every
  [pickle](../data-model/pickle.md) is of the class `Pickle`, whatever its
  tag. These classes are closed: what their values do is fixed by the data
  model, so no class is under them, and none can be.

The classes under `Object`:

* A class a program defines with a [class statement](../flan/classes.md)
  -- each is directly under `Object`, or under another class a program
  defines, its superclass (see [subclasses](../flan/classes.md#subclasses)),
  and is no built-in object: it has a
  name, its `iota` named after it, and its `iota` takes the next sequence
  number when the statement is evaluated, which makes a new class each
  time. Its objects' `iota`s are named after it too.
* `Class` -- The class of classes: every class is an instance of it, a
  metaclass directly and any other class through its metaclass.
* `Function` -- [Functions](./function.md).
* `Guard` -- Built-in [guards](./guards.md) made by `core:guards`.
* `OutputStream` -- [Output streams](./streams.md).
* `InputStream` -- [Input streams](./streams.md#input-streams) (sealed;
  `RewindableInputStream` is under it).
* `RewindableInputStream` -- [Rewindable input
  streams](./streams.md#rewindable-input-streams), under `InputStream`.
* `StreamMark` -- [Stream marks](./streams.md#streammark) placed on a
  `RewindableInputStream`.
* `Intrinsics` -- The [intrinsics object](./intrinsics.md).
* `Breaker` -- [Breakers](./breaker.md).
* `FileSystem` -- The [file system](./file-system.md).
* `Terminal` -- The [terminal object](./terminal.md).
* `Error` -- [Errors](./error.md).
* `Vats` -- [`vats`](./vats.md), the capability to make vats.
* `Vat` -- [Vats](./vats.md) made with it.
* `Forwarder` -- What stands in one vat for an object of another (see
  [what crosses](./vats.md#what-crosses)).
* `Debugger` -- [`debugger`](./debugger.md), the capability which shows
  objects' state.
* `DebuggerFormat` -- [`debugger.format`](./debugger.md#methods), the data
  format which writes showing objects' state.
* `FormatReader` -- A [format reader](./data-formats.md#formatreader) returned
  by `format.reader(...)` to read a series of values or strings from a
  `RewindableInputStream`.

Each class is reached by name in [`core:base`](./imports.md#core), one of
the system's namespaces for general use. A program names some of them with
no import: `Any`, `Value`, `Object`, the data types' classes, `Error`, and
`Function`, which are in every program's
[universal prelude](./imports.md#the-universal-prelude); the others it
imports. The classes are built-in objects shared by every [vat](./README.md#vats):
each has a name, and its `iota` is minted before anything a program makes
(see [identity-bearing objects](./README.md#identity-bearing-objects)).

## Methods

Every value has `.class`, one of the
[universal methods](../data-model/README.md#universal-methods): the value's
class.

```console
$ fvi --no-read --write-format=debug:compact '[(1).class, "a".class, {}.class, #t@1(1).class, intrinsics.iota().class, stdout.class]'
[#Class(Int),#Class(String),#Class(Record),#Class(Pickle),#Class(Iota),#Class(OutputStream)]
```

A class has what every object has, and:

* `.name :: Symbol` -- The class's name, a [`symbol`](../data-model/symbol.md):
  `@Function`, `@Int`, and so on.
* `.superclass :: Class | void` -- The class's superclass, or `void` for `Any`.
* `."op as from"(value :: Any) :: Any | void` -- The value converted to
  this class, or `void` for no answer: the class's side of the [coercion
  operator](../flan/operators.md#the-coercion-operator-as), which calls it
  when the value's own `op as` gives no answer. By default it gives none;
  a [class a program defines](../flan/classes.md#getters-and-operators) may
  define its own, as a static method.
* `."op instanceof from"(value :: Any) :: Boolean` -- Whether the value's
  class is this class or a class under it: the class's side of the
  [instance-test
  operator](../flan/operators.md#the-instance-test-operator-instanceof),
  <code><i>value</i> instanceof <i>class</i></code>, which calls it, and which
  is how it is usually written.
* `.accepts(item :: Any) :: Boolean` -- Whether the class, as a guard, accepts
  the item: for a class, whether the item is an instance of it, as `op
  instanceof from` says, so that `C.accepts(x)` and `x instanceof C` always
  agree.
* `.assertAccepts(item :: Any) :: void` -- Produces `void` if the class
  accepts the item, and is otherwise an error, ``The value must be accepted
  by `<guardName>`; got <value>.``, the problem
  [`NotAccepted`](../flan/errors.md#notaccepted), with _guardName_ the class's
  name.

```console
$ flan --eval 'import { Class } from core:base; => [errors.messageOf.class == Function, Function.name, Function.class.class == Class, Function.superclass == Object]'
[
  true,
  @Function,
  true,
  true
]
```

```console
$ flan --eval 'import { Class } from core:base; => [[stdout instanceof Any, stdout instanceof Function, Function instanceof Class], [1 instanceof Int, 1 instanceof Value, 1 instanceof Any, 1 instanceof Object]]'
[
  [
    true,
    false,
    true
  ],
  [
    true,
    true,
    true,
    false
  ]
]
```

`.accepts()` and `.assertAccepts()` are the **guard protocol**. A **guard**
is an object that decides what values may be bound: classes, built-in
[`Guard`](./guards.md) objects made by `core:guards`, and any other object with
these two methods (a [`Forwarder`](./vats.md#what-crosses) included) can stand
after `::` as an [argument guard](../flan/functions.md#argument-guards),
[result guard](../flan/functions.md#result-guards), or
[declaration guard](../flan/declarations.md#guards). The word "guard" comes
from the [E language](http://www.erights.org/elang/guarding/index.html)
(erights.org, "Guarding"). Unlike E's guards, Flan's guards only accept or
throw (`.accepts()` and `.assertAccepts()`) and never coerce values --
conversion stays with the [coercion
operator](../flan/operators.md#the-coercion-operator-as) `as`. The manual's
fuller [type notation](../../development/documentation-guidelines.md#form)
keeps the word "type" for programmer familiarity and precedent with
TypeScript, though it is meant to grow into the same guards.

```console
$ flan --eval '[[Int.accepts(1), Value.accepts(stdout), Any.accepts(stdout)], try { => Int.assertAccepts("a") } catch (e) { => e.problem }]'
[
  [
    true,
    false,
    true
  ],
  #core.problem.NotAccepted@1 {
    className: @String,
    guardName: @Int
  }
]
```

## Metaclasses

Every class but a metaclass has a **metaclass**: a class whose one
instance it is, which its `.class` gives. The metaclass of a class `C` is
named `metaclass C` (`.name` gives `@"metaclass C"`), with a prefix as
other made names have one (`get x`, `op +`). As in Smalltalk-80 (which
names it with a suffix instead, `C class`), its superclass is the metaclass
of `C`'s superclass, and for `Any`, which has none, `Class`; so the
metaclasses form a tree as their classes do, under `Class`. A metaclass is
of the class `Class`, and has no metaclass of its own: so `Class.class` is
`metaclass Class`, whose class is `Class`.

```
Class
└── metaclass Any
    ├── metaclass Value     metaclass Array, metaclass Int, and the rest
    ├── metaclass Iota
    └── metaclass Object    metaclass Class, metaclass Function, ..., and
                            those of the classes a program defines
```

A subclass's metaclass is under its superclass's metaclass, as the
subclass is under its superclass, so a subclass's class object has its
superclass's static methods, those it defines replacing those of the same
name. And as an object of a class has a part of each class over its own,
a class a program defines, as the instance of its metaclass, has a part of
each class over it defined by a program, each holding that class's static
variables: a subclass has its own copies of its superclass's, made by the
superclass's static constructor as the subclass is made (see [class
initialization](../flan/initialization.md#class-initialization)).

So a class is an instance of its metaclass, of the metaclasses above it,
of `Class`, and of `Object` and `Any`, and of nothing else: `Int
instanceof Class` and `Int instanceof Int.class` are `true`, and `Int
instanceof Value` is `false`, as `Int` is an object. A class's own
methods, the ones which [static methods](../flan/classes.md#static-methods)
define for a class a program defines, are its metaclass's. A metaclass
makes no instance with `new`: its one instance already exists.

The metaclass of a class a program defines is a class of the same kind,
defined by the class's text: its instance variables are the class's static
variables, its methods the class's static methods, and its constructor the
class's static constructor (see [class
initialization](../flan/initialization.md#class-initialization)). The class
is made as any object of a class a program defines is: its parts, its
methods flattened from them, and its readiness, by the same rules (see
[readiness](../flan/initialization.md#readiness)).

Each built-in class's metaclass is a built-in object, the same in every
vat, as its class is. A class a program defines has its metaclass made with
it, whose `iota` takes the sequence number after the class's. An anonymous
[class expression](../flan/classes.md#class-expressions)'s class is named
`(anonymous)`, and its metaclass `metaclass (anonymous)`; their `iota`s have
no name, so their written forms show their sequence numbers. A [member
class](../flan/classes.md#member-classes) is named the name it is declared
with, and one is made for each object of its outer class, each with an
`iota` of its own.

```console
$ flan --eval 'import { Class } from core:base; => [[Int.class.name, Int.class.superclass.name, Any.class.superclass == Class, Class.class.name, Class.class.class == Class], [Int instanceof Class, Int instanceof Int.class, Int instanceof Value, Int.class instanceof Class]]'
[
  [
    @"metaclass Int",
    @"metaclass Value",
    true,
    @"metaclass Class",
    true
  ],
  [
    true,
    true,
    false,
    true
  ]
]
```

## Construction

A class's own methods are the class object's methods, as `.name` and
`op instanceof from` are: its metaclass's, as an object's methods are its
class's. `Class` has `.name`, `.superclass`, `op instanceof from`,
`.accepts()`, and `.assertAccepts()`, which every class shares. Every class
has `op new` too (its metaclass's own, for a class which makes instances,
and otherwise `Class`'s), which
[<code>new
<i>class</i>(<i>arguments</i>)</code>](../flan/expressions.md#construction-new)
calls to make an instance: `new C(a)` is `C."op new"(a)`, a method call like any
other, which may be written out.

* `Error` makes an error from a problem, with an optional cause and stack:
  `new Error(problem, cause: c, stack: s)` (see [`Error`](./error.md#how-errors-are-made)).
* A class a program defines makes an object, of the arguments its
  constructor takes (see [classes](../flan/classes.md#objects)).
* Every other class makes no instance this way, and its `op new` is an
  error, ``Cannot make an instance of class `<class>` with `new`.``:
  `Any`, `Value`, and `Object`, which are abstract; the classes of the data
  types, whose values are written as literals or made by their methods; the
  classes of objects which only the system makes (`Function`,
  `OutputStream`, `Iota`, `Class`, and the rest); and the metaclasses.
* A `new` of a value which is not a class is an error too, ``Cannot use
  `new` with <value>: it is not a class.``, as is an `instanceof` whose
  right-hand side does not answer it (``Cannot use `instanceof` with …``).

Each is a catchable [problem](../flan/errors.md#runtime-errors),
`core.problem.NotConstructable@1 { className }` and
`core.problem.NotAClass@1 { className, operator }`.

```console
$ flan --eval '[[new Error(#my.P@1(1)).problem, Error."op new"(#my.P@1(2)).problem], try { new Int(1) } catch (e) { => e.problem }]'
[
  [
    #my.P@1(1),
    #my.P@1(2)
  ],
  #core.problem.NotConstructable@1 {
    className: @Int
  }
]
```

Classes are compared as objects are (see [objects](./object.md)): equal
only when they are the same class, and ordered by their own classes (their
metaclasses) first. So `Any` is before `Class` (`metaclass Any` being before
`metaclass Class`), and `Alpha` is before `Zebra` even when `Zebra` was made
first:

```console
$ flan --eval 'import { Class } from core:base; class Zebra {}; class Alpha {}; => [Any == Class, Any :<: Class, Alpha :<: Zebra, Alpha.iota :>: Zebra.iota]'
[
  false,
  true,
  true,
  true
]
```

## Readiness

A class a program defines is **ready** once its static initialization is
complete; every built-in class always is. Until then, its static methods
may not be called, but the methods every class has (`op new`, `op
instanceof from`, `.accepts()`, `.assertAccepts()`, `.name`, and
`.superclass`) and the methods every value has (`.objectReady` among them)
work, so `new` of the class in its own static initialization makes an
object. See [class
readiness](../flan/initialization.md#class-readiness).

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes a
class as <code>#Class(<i>name</i>)</code>, whatever its metaclass, and an
object by its class's name, as <code>#<i>class</i>(...)</code>: so an
object of a class a program defines as `#Point(7)`, with its sequence
number (see [classes](../flan/classes.md#output-forms)). The interchange
formats do not write either, and the written form of a data value never
mentions its class.

```console
$ fvi --no-read --write-format=debug:compact '[stdout.class, Any, (1).class]'
[#Class(OutputStream),#Class(Any),#Class(Int)]
```
