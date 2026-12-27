Capability attenuation and revocation
=====================================

Making least-privilege delegation short to write. Today a
[capability](../flan/grant.md#the-grant) is handed on whole:
[`fileSystem`](../../src/flan-system/skeletons/core/base/FileSystem.flan) opens
any file the process can, and a vat can give another one directory of it, or a
read-only view, only by writing a class which forwards to it, and making an
object of that in a third vat, since a vat [takes no
calls](../flan/vats.md#runs-are-synchronous) while it waits on one of its own; and
a capability once handed on is withdrawn only by ending a vat. Two pieces would
change that:

* **Attenuation**: methods which make a narrower capability from a wider
  one, such as `fileSystem.subDirectory(path)` and `fileSystem.readOnly()`.
* **Revocation**: a revocable forwarder, which stands for an object until
  it is revoked, after which a call through it is an error: the caretaker
  of the object-capability tradition, as in E.

Decided so far: nothing beyond the direction. Both depend on the boundary where
values cross between vats (see [what
crosses](../flan/vats.md#what-crosses)), and are best designed with
it, as is [replaying a vat](./replaying-a-vat.md).

Open: which capabilities have narrowed forms, and what those forms are; and what
a call through a revoked forwarder gives.
