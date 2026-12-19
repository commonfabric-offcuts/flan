Capability attenuation, revocation, and record/replay
=====================================================

Making least-privilege delegation short to write, and using the vat
boundary to record a run. Today a [capability](../runtime/imports.md#the-grant)
is handed on whole: [`fileSystem`](../runtime/file-system.md) opens any file
the process can, and a vat can give another one directory of it, or a
read-only view, only by writing a class which forwards to it; and a
capability once handed on is withdrawn only by ending a vat. Three pieces
would change that:

* **Attenuation**: methods which make a narrower capability from a wider
  one, such as `fileSystem.subDirectory(path)` and `fileSystem.readOnly()`.
* **Revocation**: a revocable forwarder, which stands for an object until
  it is revoked, after which a call through it is an error: the caretaker
  of the object-capability tradition, as in E.
* **Record and replay**: every effect a vat has on the world goes through
  a capability it was granted, and every value has a canonical form, so a
  log of what crosses a vat's boundary (each call in and out, and each
  result, as canonical values) would let a run be replayed offline,
  deterministically and with no external I/O, for debugging and as a
  harness for testing programs.

Decided so far: nothing beyond the direction. All three rest on the
boundary where values cross between vats (see [what
crosses](../runtime/vats.md#what-crosses)), and are best designed with it.

Open: which capabilities have narrowed forms, and which; what a revoked
forwarder gives; and what a log records (a vat's children included or
not), how it is written, and how a replay supplies a capability's results.
