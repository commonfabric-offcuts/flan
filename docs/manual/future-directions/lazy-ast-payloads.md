Lazy AST payloads
=================

Building an AST node's payload only when something needs it. An
[AST node](../flan/ast/README.md) is a `pickle`, and the JS implementation
builds each node's payload as it makes the node: a `record` of its fields,
the `array`s and `symbol`s in it, and the `pickle` itself, each a frozen
value. Parsing makes the nodes, and then needs only their fields, which a
node also keeps directly; the payload is needed only when something writes
the node, hashes it, or compares it with another.

The reason is the speed of reading Flan. A profile of the parse of a
program of calls (the `lang-identifier-parse` benchmark) puts about a fifth
of its time in making those values (constructing the `record`s and
`pickle`s, and freezing each value). And a call, getter call, or method
call is two nodes since the `Call` came to take a `Message`, which made
that case about 15% slower, most of it in making the second node's
payload. Building payloads lazily would likely make parsing faster than it
was before then.

Decided so far: nothing beyond the direction; the cost was accepted when
the `Message` node came in, with this as the way to recover it.

Open: how a `pickle` would hold a payload it has not built yet while
keeping the data model's rules (immutability, equality, and ordering), and
whether the same would pay for other values made in bulk.
