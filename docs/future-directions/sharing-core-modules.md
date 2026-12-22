Sharing `core:` modules across vats
===================================

Each vat makes its own of a [`core:` source written in
Flan](../manual/runtime/imports.md#sources-written-in-flan), the first time one of
its programs imports it: the source's module is evaluated in the vat, so
that its functions are the vat's own objects. The module's text is parsed,
and prepared, once per process, but each vat evaluates it again.

Decided so far: the aim is to avoid even that, sharing a module's pure
representation (its parse tree, or a [bytecode](./bytecode.md)) across vats,
so that a vat has a module's functions without evaluating it anew.

Open: what is shared, and how a module's functions are then a vat's own
(or need not be).
