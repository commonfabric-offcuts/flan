Runtime library
===============

The [language](../language) defines values, their syntax, and the expressions
that navigate them, and the **language runtime** is what evaluates them. A
context that invokes the runtime, such as the `fvi` tool or a program
embedding the `fabrival` library, provides more than the language: the
bindings an expression starts from, and values which exist only at run time
and describe the context itself. This section covers that **runtime
library**: what a context provides beyond the language, and how such values
behave.

Contents:

* [`globals`](./globals.md): the environment variables, the raw arguments of
  the invocation, and the arguments handed to the evaluation.

## Runtime values

A runtime value is an [`instance`](../language/datatypes/instance.md) whose
tag is in the `core.` namespace, which the standard execution environment
reserves by convention (see [the `core.`
namespace](../language/datatypes/instance.md#the-core-namespace)), and whose
payload is a record of what it describes. It is an instance so that it needs
no type of its own: `.type` is `"instance"`, and `.tag` and `.payload` work
as for any instance. Each page here also names shortcut accessors for the
payload's fields.

Being an instance, a runtime value is hashed and compared like any other: it
has a hash, and an instance written in a program with the same tag and
payload is equal to it and indistinguishable from it afterward. It is not
meant for interchange, and its tag has no version, which the
[tag syntax](../language/datatypes/instance.md#syntax) of the interchange
formats requires of a tag with a prefix: so FVAL1 and
[FVJ1](../language/fvj1.md) both refuse to write it, by the tag alone, and
the [`debug` form](../debug.md) is how it is written out (for debugging).
FVAL1 does not read it either; a program can write it, since the `fvi`
language syntax reads such tags. The `core.` convention is only that: the
language accepts a `core.` tag like any other, and the bare tag `core` is an
ordinary tag.
