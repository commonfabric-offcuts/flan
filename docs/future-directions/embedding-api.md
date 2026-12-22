An embedding API
================

An easy way for a JavaScript program to run Flan with the `flan` library, with
documentation written for the people who do: one call which gives a
[vat](../manual/runtime/vats.md) the standard `core:` sources and a
[grant](../manual/runtime/imports.md#the-grant), ready to run a program, and a
page of this manual on how to use it.

Today all of it can be done, but in pieces. A program embedding the library
parses the Flan text, makes an import resolution out of the facilities it grants
(the print sink of `stdout`, a way to open files, and so on), makes a vat of
that, prepares the program in it, evaluates it, and converts values between
JavaScript's and Flan's by hand. The classes are public, but what explains them
is their comments in the source.

Decided so far:

* A `Vat` is the only public way to evaluate Flan. A program which uses only the
  data model and its formats needs no vat.
* The library's public API is a list of named exports, which the
  [package's README](../../src/flan-js/flan/README.md#the-public-api) gives.
  The list is expected to change as more is built on it.

Open: what the one call takes and gives; whether the API is asynchronous, which
depends on how calls between vats become messages, and on vats which run in
threads of their own; which classes stay public; and whether the library offers
its conversions between plain JavaScript values and Flan's, which only the
implementation uses today.
