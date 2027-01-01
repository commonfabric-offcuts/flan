A `Metaclass` class
===================

A class at the root of the metaclass tree, of which every metaclass would be an
instance, as in Smalltalk-80 (Goldberg and Robson's _Smalltalk-80: The Language
and its Implementation_, chapter 5). Today every class, built-in or
user-defined, is the one instance of its own metaclass (`metaclass Point`), the
metaclasses' superclasses parallel their classes' up to `metaclass Any`, whose
superclass is `Class`, and a metaclass's own class is `Class` (see
[classes](../../src/flan-system/skeletons/core/base/Class.flan)). A `Metaclass`
class would close that loop, as Smalltalk-80's does.

Decided so far: this is to be pursued only if it turns out to be the best
way to solve some other problem. Nothing calls for it today.
