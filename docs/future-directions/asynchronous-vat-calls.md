Asynchronous calls between vats
===============================

Having a call from one [vat](../flan/vats.md) into another be a message, which
the caller sends without waiting for what comes of it.

Today such a call runs to its end before it returns, in the caller's thread and
on its stack (see [runs are synchronous](../flan/vats.md#runs-are-synchronous)).
That is a first step. What is intended:

* **A call between vats is an eventual send,** which gives a promise for its
  result, as in [E](http://www.erights.org/elib/concurrency/msg-passing.html).
  This is the model which `async` and `await` have made usual.
* **Each vat has a stack of its own.** No vat's calls are on another's stack, so
  how much one has in use makes no difference to any other.
* **Until then, a synchronous call stands for a send whose sender blocks on the
  promise.** So what a synchronous call does is to be what such a send would do.
  This is why a vat which waits on a call refuses any call into it, with
  [`VatBlocked`](../flan/errors.md#vatblocked).
* **What crosses is data, and objects as forwarders.** A vat is a boundary
  between separate computations, and what is on the other side need not always
  be Flan. So Flan's own protocols, such as those of guards and classes, aren't
  to be made to work better across it, and a forwarder may come to pass on less
  of them than it does now.

One kind of message is there already: what the system has to tell a
[supervisor](../flan/vats.md#supervisors). It waits in a queue, as what is sent
to a [vat of E's](http://www.erights.org/elib/concurrency/vat.html) does, is
delivered when its vat is free, one at a time, and nobody waits for what comes
of it. That is the first step: a send needs the same queue, and the rest of what
is open below.

Vats which don't share a stack close two of the gaps in [a threat model for
vats](./vat-threat-model.md): a vat can't end another by calling it when little
of the stack is left, and can't tell how much of it another is using. Likewise,
how deep a child's calls can go no longer depends on its maker's, which is the
[shortfall in
determinism](../development/determinism-shortfalls.md#a-childs-stack-overflow)
of a child's stack overflow.

Decided so far: the intent above, and none of the design.

Open:

* The syntax of a send, and of waiting for a promise.
* Whether a vat takes other messages while it waits for a promise, as a
  JavaScript program does while it awaits one. Then the vat could be called back
  meanwhile, which is refused today. And if so, what error it is to call a
  breaker of the vat's from a message on whose stack the breaker's block isn't.
* The order in which sends arrive, and what [replaying a
  vat](./replaying-a-vat.md) needs to have recorded of it.
* How an error reaches whoever holds the promise, and how the ending of the vat
  which was to keep it does.
* What becomes of a synchronous call: whether there still is one.
* How a stream crosses. An input stream is [made
  again](../flan/vats.md#what-crosses) in the other vat today, and shares what
  has been read with the original. Once calls are messages, it could cross as a
  forwarder.
* The host's side, which could come first. The command-line tools, or a program
  which [embeds](./embedding-api.md) Flan, could run each vat which they make in
  a thread of its own, and talk to it through promises. Running out of stack or
  memory would then end just that vat, and the host could stop one which never
  ends. What the messages are, how data is written in them, in what order output
  appears, and what starting a thread costs are all to be settled.
