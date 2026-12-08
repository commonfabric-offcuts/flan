Runtime library: classes
========================

A **class** is the [object](./object.md) that `.class` yields: every value
is of a class, which says what the value does, as its methods. A class is
itself an object, so it has an [`iota`](./iota.md), is
[equal](../data-model/README.md#equality) only to itself, and is of a class,
`Class`, the class of classes, which is its own class.

A value's class and its [type](../data-model/README.md) answer different
questions. `.type`, a [`symbol`](../data-model/symbol.md), says what a value
is as data, which is what the formats and the comparisons go by; `.class`
says what it does. Each data type's values are of one class, `Int` for
`int`s and so on, and an `iota` is of the class `Iota`; every
[object](./object.md) has the type `object`, whatever its class.

## The class tree

```
Base
├── Value     Array, Blob, Boolean, Float, Hash, Int, Null,
│             Pickle, Quant, Record, String, Symbol, Undefined
└── Object    Breaker, Class, Error, FileSystem, Function, InputStream,
              Intrinsics, Iota, OutputStream, Terminal
```

* `Base` -- The root: every class is under it, and it has no
  superclass.
* `Value` -- The values without identity, which are
  [compared](./comparison.md) by their contents: the classes of the data
  types are under it. `Value` means "compared by contents", not "pure
  data": a record holding [`stdout`](./streams.md) is a `Value`, of the
  class `Record`, though it contains an identity-bearing object. (A test for
  a value with no identity anywhere in it is to come with the evaluator of
  programs in a vat of their own.)
* `Object` -- The [identity-bearing](./README.md#identity-bearing-objects)
  values: `Iota`, and the classes of objects.

`Value` and `Object` are abstract: no value's class is either of them.

The classes under `Value`, one per data type, each its type's name
capitalized:

* `Array`, `Blob`, `Boolean`, `Float`, `Hash`, `Int`, `Null`,
  `Pickle`, `Quant`, `Record`, `String`, `Symbol`, `Undefined` -- The
  classes of the values of [those types](../data-model/README.md). Every
  [pickle](../data-model/pickle.md) is of the class `Pickle`, whatever its
  tag. These classes are closed: what their values do is fixed by the data
  model, so no class is under them, and none can be.

The classes under `Object`:

* A class a program defines with a [class statement](../flan/classes.md)
  -- each is directly under `Object`, and is no built-in object: it has a
  name, its `iota` named after it, and its `iota` takes the next sequence
  number when the statement is evaluated, which makes a new class each
  time. Its objects' `iota`s are named after it too.
* `Class` -- The class of classes.
* `Iota` -- [`iota`s](./iota.md).
* `Function` -- [Functions](./function.md).
* `OutputStream` -- [Output streams](./streams.md).
* `InputStream` -- [Input streams](./streams.md#input-streams).
* `Intrinsics` -- The [intrinsics object](./intrinsics.md).
* `Breaker` -- [Breakers](./breaker.md).
* `FileSystem` -- The [file system](./file-system.md).
* `Terminal` -- The [terminal object](./terminal.md).
* `Error` -- [Errors](./error.md).

Each class is reached by name in [`core:base`](./imports.md#core), one of
the system's namespaces for general use. A program names some of them with
no import: `Base`, `Value`, `Object`, the data types' classes, `Error`, and
`Function`, which are in every program's
[universal prelude](./imports.md#the-universal-prelude); the others it
imports. The classes are built-in objects:
each has a name, and its `iota` a negative sequence number, as every
built-in object's has (see
[identity-bearing objects](./README.md#identity-bearing-objects)). They are
the same in every [vat](./README.md#vats).

## Methods

Every value has `.class`, one of the
[universal methods](../data-model/README.md#universal-methods): the value's
class.

```
$ fvi --no-read --write-format=debug:compact '[(1).class, "a".class, {}.class, #t@1(1).class, iota().class, stdout.class]'
[#object(Int),#object(String),#object(Record),#object(Pickle),#object(Iota),#object(OutputStream)]
```

A class has what every object has, and:

* `.name` -- The class's name, a [`symbol`](../data-model/symbol.md):
  `@Function`, `@Int`, and so on.
* `.superclass` -- The class's superclass, or `void` for `Base`.
* `."op instanceof from"(<value>)` -- Whether the value's class is this
  class or a class under it, a [`boolean`](../data-model/boolean.md): the
  class's side of the
  [instance-test
  operator](../flan/operators.md#the-instance-test-operator-instanceof),
  `<value> instanceof <class>`, which calls it, and which is how it is
  usually written.

```
$ fvi --no-read --write-format=compact 'import { Class } from core:base; iota.class == Function; Function.name; Class.class == Class; Function.superclass == Object'
true
@Function
true
true
```

```
$ fvi --no-read --write-format=compact 'import { Class } from core:base; [stdout instanceof Base, stdout instanceof Function, Function instanceof Class]; [1 instanceof Int, 1 instanceof Value, 1 instanceof Base, 1 instanceof Object]'
[true,false,true]
[true,true,true,false]
```

## Construction

A class's own methods are the class object's methods, as `.name` and
`op instanceof from` are; there is no separate kind of method for a class.
Among them, every class has `op new`, which
[`new <class>(<arguments>)`](../flan/expressions.md#construction-new) calls to
make
an instance: `new C(a)` is `C."op new"(a)`, a method call like any other,
which may be written out.

* `Error` makes an error from a problem, with an optional cause and stack:
  `new Error(problem, cause: c, stack: s)` (see [`Error`](./error.md#how-errors-are-made)).
* A class a program defines makes an object, of the arguments its
  constructor takes (see [classes](../flan/classes.md#objects)).
* Every other class makes no instance this way, and its `op new` is an
  error, ``Cannot make an instance of class `<class>` with `new`.``:
  `Base`, `Value`, and `Object`, which are abstract; the classes of the data
  types, whose values are written as literals or made by their methods; and
  the classes of objects which only the system makes (`Function`,
  `OutputStream`, `Iota`, `Class`, and the rest).
* A `new` of a value which is not a class is an error too, ``Cannot use
  `new` with <value>: it is not a class.``, as is an `instanceof` whose
  right-hand side is not a class (``Cannot use `instanceof` with …``).

Each is a catchable [problem](../flan/errors.md#runtime-errors),
`core.problem.NotConstructable@1 { class }` and
`core.problem.NotAClass@1 { type, class?, operator }`.

```
$ fvi --no-read --write-format=compact '[new Error(#my.P@1(1)).problem, Error."op new"(#my.P@1(2)).problem]; try { new Int(1) } catch (e) { => e.problem }'
[#my.P@1(1),#my.P@1(2)]
#core.problem.NotConstructable@1{class:@Int}
```

Classes are compared as objects are: two classes are of the one class,
`Class`, so the [intra-type comparisons](./comparison.md#the-intra-type-comparisons)
compare them, equal only when they are the same class.

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes a
class as it writes any object, by its name; and so an object of a class a
program defines, by its class's name, its `iota`'s (see
[classes](../flan/classes.md#output-forms)). The interchange formats do not
write one, and a value's written form never mentions its class.

```
$ fvi --no-read --write-format=debug:compact '[stdout.class, Base, (1).class]'
[#object(OutputStream),#object(Base),#object(Int)]
```
