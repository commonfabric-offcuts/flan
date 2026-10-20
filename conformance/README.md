Conformance
===========

This directory contains a set of conformance test cases.

## Directories

The cases are separated into directories named for the general area being
tested.

Each directory contains:

* An optional "round trip" file.
* Zero or more "access" case files.

## Round Trip Cases

A "round trip" file consists of a series of one or more cases, separated by a
blank line. Each case includes the text of a single value in "simple indented
form" with two-space indents.

To be considered correct, an implementation must demonstrate:

* Conversion from simple indented form to compact single-line form.
* Conversion from compact single-line form to simple indented form (with
  two-space indents).

## Access Cases

An "access" file consists of, in order:

* The text of a single value (no specific spacing requirement).
* A blank line.
* One or more access expressions, each starting at the start of a line.

Access expressions are of the form `value<path> == <result>`, where `value` is
literal and `<path>` is one or more path components, and `<result>` is the
expected result in text form (no specific spacing requirement).

To be considered correct, an implementation must demonstrate:

* For each access, extracting the indicated component of the value, outputting a
  value which is equal to the corresponding `<result>`. Comparison can be
  performed textually, after converting `<result>` into a consistent output
  form (e.g. compact single-line form).
