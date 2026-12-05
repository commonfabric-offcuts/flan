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

Each class is reached by name in [`core`](./README.md#core), the system's
namespace for general use:

* `core.Base` -- The root: every class is under it, and it has no
  superclass.
* `core.Class` -- The class of classes.
* `core.Function` -- [Functions](./function.md).
* `core.OutputStream` -- [Output streams](./streams.md).
* `core.InputStream` -- [Input streams](./streams.md#input-streams).
* `core.Intrinsics` -- The [intrinsics object](./intrinsics.md).
* `core.Breaker` -- [Breakers](./breaker.md).
* `core.FileSystem` -- The [file system](./file-system.md).
* `core.Terminal` -- The [terminal object](./terminal.md).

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
$ fvi --no-read --write-format=compact 'iota.class == core.Function; core.Function.name; core.Class.class == core.Class; core.Function.superclass == core.Base'
true
@Function
true
true
```

```
$ fvi --no-read --write-format=compact 'core.Base.isInstance(stdout); core.Function.isInstance(stdout); core.Class.isInstance(core.Function); core.Base.isInstance(1)'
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
$ fvi --no-read --write-format=debug:compact '[stdout.class, core.Base]'
[#object(OutputStream),#object(Base)]
```
