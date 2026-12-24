A test for pure data
====================

A way for a program to ask whether a value is **pure data**: whether it has no
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) or
[object](../../src/flan-system/skeletons/core/base/Object.flan) anywhere in it.
A program which stores a value, or writes it as
[FVAL1](../formats/fval1/README.md), learns that there is an object somewhere
inside it only from the error of doing so. The error names the object's class,
and not where in the value it is:

```console
$ flan
> const entry = { log: { to: [1, stdout] } }
> entry instanceof Value
true
> dataFormats.fval1.write(stdout, entry)
(entry #3):1:1-38: Cannot write a value of class `OutputStream` as FVAL1.
```

The class [`Value`](../../src/flan-system/skeletons/core/base/Value.flan) does
not answer the question, since it is about the value itself, and not what is in
it: `[stdout]` is an `Array`, and so a `Value`. A program can look through a
value on its own, but has to know each type which holds others.

The test would say yes to a value of any type of the data model, if the same is
so of every value in it: an array's elements, a record's values, a pickle's
payload, and a message's arguments, at any depth. So it is what the
[`fid1`](../formats/hashing.md) hash already requires of a value.

A sketch, as a [guard](../flan/guards.md) of
[`core:guards`](../../src/flan-system/skeletons/core/guards.flan), so that it
can be written on a function's argument, a variable, or a class's member, as
well as asked:

```scala
import { data: Data } from core:guards

fn store(entry :: Data) { ... }

Data.accepts([1, { a: "x" }])   // `true`
Data.accepts([1, stdout])       // `false`
```

Decided so far: nothing beyond the direction.

Open:

* **What it costs.** A test which walks the value takes time in proportion to
  its size, and as a guard on a function's argument, it does so at each call.
  A value never changes, so the answer could be kept with it, or worked out as
  each value is made from those put into it. Either makes every value, or the
  making of it, a little more expensive, for a question which few programs ask.
* **What a walk does with a value nested very deep.** Comparing and writing each
  have a [limit](../limits.md#nesting-depth), and past it are an error which
  ends the run. An answer known as each value is made would need no limit.
* **What a [forwarder](../../src/flan-system/skeletons/core/base/Forwarder.flan)
  is.** It is an object, so by the rule above, a value with one in it is not
  pure data. What it stands for, in the other vat, never is either, since data
  crosses between vats as it is. That seems the right answer, but how vats are
  to be linked and replayed may have a say in it.
* **How it stands to what a format can write.** Being pure data is needed for a
  value to be written, but is not enough. FVAL1 has no way to write a pickle
  whose tag is not a type tag, and [JSON](../formats/json.md) none to write an
  `int` or a `symbol`. So a program which is about to write a value may want to
  ask that of the format, and this test would not be the answer to that.
* **Whether the test says where.** A guard's error names the class of the whole
  value, `Record` say. What a program's author wants to know is where in it the
  object is.
