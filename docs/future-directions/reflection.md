Reflection
==========

A program asking a value or a class about itself: which methods a class
defines (something like `.methodNames`), what a class's superclass and
metaclass offer, and the like. Today a program can ask a value for its
`.class`, and a class for its `.name` and `.superclass`, and test
`instanceof`; nothing lists a class's members.

Decided so far:

* Ordinary reflection sees only a class's public surface: its public
  methods, getters, and operators.
* Reflection that sees private parts, such as an object's instance
  variables or a class's constructor, is mediated by a capability, never
  ambient. Debugging support written in system Flan is the expected user:
  granted a capability for it, it can see what ordinary code cannot.
* An operator may want to let unprivileged code cause full introspection
  of values, for example full `debug` rendering of objects, by granting it
  a capability for that. The design should support it.

Open: the names and shapes of the reflective methods, what a capability
for private reflection looks like and where it comes from, and how
reflection interacts with [object
readiness](../flan/initialization.md#readiness).
