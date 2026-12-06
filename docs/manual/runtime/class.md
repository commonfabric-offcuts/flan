Runtime library: classes
========================

A **class** is the [object](./object.md) that `.class` yields: every object
is of a class, which says what the object does. A class is itself an
object, so it has an [`iota`](./iota.md), is
[equal](../data-model/README.md#equality) only to itself, and is of a class,
`Class`, the class of classes, which is its own class.

Values which are not objects (`int`, `string`, `record`, and the other data
types) have no class; `.type` names what they are.

## The classes there are

Each class is reached by name in [`core:base`](./imports.md#core), one of
the system's namespaces for general use:

* `Base` -- The root: every class is under it, and it has no
  superclass.
* `Class` -- The class of classes.
* `Function` -- [Functions](./function.md).
* `OutputStream` -- [Output streams](./streams.md).
* `InputStream` -- [Input streams](./streams.md#input-streams).
* `Intrinsics` -- The [intrinsics object](./intrinsics.md).
* `Breaker` -- [Breakers](./breaker.md).
* `FileSystem` -- The [file system](./file-system.md).
* `Terminal` -- The [terminal object](./terminal.md).

The superclass of each class but `Base` is `Base`.

The classes are built-in objects: each has a name, and its `iota` a
negative sequence number, as every built-in object's has (see
[identity-bearing objects](./README.md#identity-bearing-objects)). They are
the same in every [vat](./README.md#vats).

## Methods

A class has what every object has, and:

* `.name` -- The class's name, a [`symbol`](../data-model/symbol.md):
  `@Function`, `@Class`, and so on.
* `.superclass` -- The class's superclass, or `void` for `Base`.
* `.isInstance(<value>)` -- Whether the value is an object whose class is
  this class or a class under it, a [`boolean`](../data-model/boolean.md).
  A value which is not an object is an instance of no class.

```
$ fvi --no-read --write-format=compact 'import { iota } from cap:; import { Base, Class, Function } from core:base; iota.class == Function; Function.name; Class.class == Class; Function.superclass == Base'
true
@Function
true
true
```

```
$ fvi --no-read --write-format=compact 'import { stdout } from cap:; import { Base, Class, Function } from core:base; Base.isInstance(stdout); Function.isInstance(stdout); Class.isInstance(Function); Base.isInstance(1)'
true
false
true
false
```

Classes are compared as objects are: two classes are of the one class,
`Class`, so the [intra-type comparisons](./comparison.md#the-intra-type-comparisons)
compare them, equal only when they are the same class.

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes a
class as it writes any object, by its name. The interchange formats do not
write one.

```
$ fvi --no-read --write-format=debug:compact 'import { stdout } from cap:; import { Base } from core:base; [stdout.class, Base]'
[#object(OutputStream),#object(Base)]
```
