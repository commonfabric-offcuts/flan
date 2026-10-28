@this/codec-fvj1
==========

The FVJ1 encoding (`fvj1:` followed by JSON, the Fabric data model's JSON wire
format): `Fvj1Parser` reads it into values and `Fvj1Stringifier` writes values
in its canonical form. A hand-written JSON reader on `@this/lexer` is private
to this package. The manual's `language/fvj1.md` is the specification of the
mapping; the wire format itself is specified in the `labs` project.
