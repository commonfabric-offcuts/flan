@this/std-core
==============

The runtime library's streams and `globals`. `FabricStream` is the `stream`
object, a place to print to (such as the standard output): a value of type
`object` whose `printStr()` and `printValue()` hand what a program prints to
the port that whatever makes the stream supplies. `FabricGlobals` is the
`globals` value: an `instance` tagged `core.Globals` (not a type of its own)
holding the evaluation's arguments, its raw arguments, and its environment
variables.

## References

* The manual's `docs/manual/runtime/streams.md` and
  `docs/manual/runtime/globals.md`: the `stream` object's methods and the
  `globals` value's form.
