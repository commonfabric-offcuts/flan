Runtime library
===============

The [data model](../data-model) defines values, [Flan](../flan), built on the
[FVAL1](../formats/fval1) value syntax, defines the expressions that navigate
and compute them, and the **language runtime** is what evaluates those. A
context that invokes the runtime, such as the `fvi` tool or a program embedding
the `fabrival` library, provides more than Flan: the bindings an expression
starts from, and values which exist only at run time and describe the context
itself. This section covers that **runtime library**: what a context provides
beyond Flan, and how such values behave.

Contents:

* [`globals`](./globals.md): the environment variables, the raw arguments of
  the invocation, and the arguments handed to the evaluation.

## Runtime values

A runtime value is an [`instance`](../data-model/instance.md) whose tag is in
the `core.` namespace, which the standard execution environment reserves by
convention (see [the `core.`
namespace](../data-model/instance.md#the-core-namespace)), and whose payload is
a record of what it describes. It is an instance so that it
needs no type of its own: `.type` is `@instance`, and `.tag` and `.payload`
work as for any instance. Each page here also names shortcut accessors for the
payload's fields.

Being an instance, a runtime value is hashed and compared like any other: it has
a hash, and an instance written in a program with the same tag and payload is
equal to it and indistinguishable from it afterward. It is not meant for
interchange, and its tag has a prefix and no version, the recommended form of a
tag outside interchange. Such a tag is outside the interchange syntax, since the
[type tag syntax](../data-model/README.md#tags) of the interchange formats
requires a version: so FVAL1 and [FVJ1](../formats/fvj1.md) both report an error
on writing it, by the tag alone, and the [`debug` form](../formats/debug.md) is
how it is written out (for debugging). FVAL1 does not read it either; a program
can write it, since Flan reads such tags. The `core.` convention is only that:
Flan accepts a `core.` tag like any other, a `core.` tag with a version is a
type tag that FVAL1 and FVJ1 carry, and the bare name `core` has no special
meaning.
