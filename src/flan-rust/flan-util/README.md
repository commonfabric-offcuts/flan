flan-util
=========

Shared foundational utilities for the Rust Flan implementation, with zero
external dependencies and no OS I/O:

* `wtf8`: `Wtf8String` and `Wtf8Buf`, representing Flan strings as sequences of
  Unicode code points (unpaired surrogates included) in WTF-8 encoding, where
  byte order equals code point order.
* `identifier`: predicates and limits for identifiers, minimal whole numbers,
  tags, type tags, unquoted tags, and unquoted record keys.
* `location`: source spans (`Span`), 1-based line and column positions
  (`LineCol`, `LineTally`), and span location formatting.
* `byte_codec`: strict hex and unpadded base64url encoding and decoding.
* `error`: format depth limits and structured syntax, runtime, and CLI error
  types.

## References

* Simon Sapin, [The WTF-8 encoding](https://wtf-8.codeberg.page/): the
  well-formedness and surrogate-pair concatenation rules followed by
  `Wtf8String` and `Wtf8Buf`.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648), section 5: the base64url
  alphabet and canonical encoding rules followed by `byte_codec`.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  sections 2.5.1 through 2.5.3: the tag and type tag syntaxes and limits.
