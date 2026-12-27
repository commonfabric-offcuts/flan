Codec extensions
================

Ways for the codecs (FVAL1, FVJ1, and any later formats in the same
family) to give a tag a better interpretation than a pickle when decoding,
and for objects of user-defined classes to have written forms.

Today a value whose tag the system has no better interpretation for is
read as a pickle, an inert value of class `Pickle` holding its tag and
payload, and an object of a user-defined class has no written form in
FVAL1 or FVJ1.

Decided so far:

* A pickle is always a `Pickle`. A better interpretation of a tag comes
  from a codec's decoding step, never from a class consulted at run time
  while a program holds the pickle.
* For any syntactically valid encoded form, decoding and then re-encoding
  gives the same encoded form. The decoded value is a pickle only when no
  better interpretation is defined. It is an error to encode a pickle whose tag
  has a better interpretation, so that no two unequal values share an encoded
  form: neither `#Message@1 {}` nor `#EpochDay@1(7)` can be written as FVJ1, for
  instance (see [FVJ1 encoding errors](../flan/errors.md#fvj1-encoding-errors)).
  This may be revisited: such a pickle could be written when its payload is a
  valid state for the tag, so that it reads back as that interpretation.

Open: how a codec learns of a better interpretation (registration, and by
whom); whether and how a user-defined class takes part, an object giving
its state as a pickle and decoding making an object of the class from one;
and what authority, if any, such registration needs.
