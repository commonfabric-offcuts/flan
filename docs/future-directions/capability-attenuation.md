Capability attenuation and revocation
=====================================

Making least-privilege delegation short to write.
[`fileSystem`](../../src/flan-system/skeletons/core/base/FileSystem.flan) has
methods which make a file system that can do less, `.subDirectory()` and
`.readOnly()`. Any other [capability](../flan/grant.md#the-grant) is handed on
whole. A vat can give another a narrower one only by writing a class which
forwards to it, and making an object of that in a third vat, since a vat [takes no
calls](../flan/vats.md#runs-are-synchronous) while it waits on one of its own. And
a capability once handed on is withdrawn only by ending a vat. Two pieces would
change that:

* **Attenuation**: methods which make a narrower capability from a wider one, for
  the others too, such as one of `vats` which limits what its vats can be granted.
* **Revocation**: a revocable forwarder, which stands for an object until
  it is revoked, after which a call through it is an error. This is Redell's
  caretaker, which [_Robust
  Composition_](https://papers.agoric.com/papers/robust-composition/abstract)
  writes in E (section 9.3).

Decided so far: the two methods of `fileSystem`, whose limits only add up, and
cross into another vat with it. Beyond those, nothing but the direction. Both
pieces depend on the boundary where values cross between vats (see [what
crosses](../flan/vats.md#what-crosses)), and are best designed with it, as is
[replaying a vat](./replaying-a-vat.md).

Open: which other capabilities have narrowed forms, and what those forms are; and
what a call through a revoked forwarder gives.
