FVJ1
====

FVJ1 ("Fabric Value JSON, version 1") is the JSON-based wire format of the
Fabric data model: the text `fvj1:` followed by JSON, in which the types JSON
cannot carry directly appear as single-key objects whose key is a type tag
with a `/` in front, such as `{"/Bytes@1":"AQID"}`. The wire format itself is
specified by the `labs` project, in
`docs/specs/space-model-formal-spec/3-json-encoding.md`; that document is the
authority on what the text means. This page specifies how `FabricValue`s map
onto it in both directions, which texts an implementation writes, and which
it refuses.

`fvi` reads FVJ1 with `--read-format=fvj1` and writes it with
`--write-format=fvj1`; the library has the same two operations.

## Reading

An FVJ1 text is the prefix `fvj1:` and then one JSON value, carried as UTF-8
under the same [text encoding](./README.md#text-encoding) rules as the value
syntax. JSON whitespace
(space, tab, newline, carriage return) may appear before the prefix, between
the prefix and the JSON, inside the JSON wherever JSON allows it, and after.
A series of values is simply one such text after another. Reading follows the
wire format exactly, with these refusals the format calls for: a number
written as `-0`, a number too large for an IEEE 754 double, an object naming
one key twice, and every reserved-form violation listed below.

The JSON value becomes a `FabricValue` by this mapping:

| JSON | `FabricValue` |
|------|---------------|
| `null`, `true`, `false` | `null`, `boolean` |
| A number | `float`. JSON has one kind of number, and it is this one; `fvj1:42` reads as the float `42.`. |
| A string | `string` |
| An array | `array`. An element `{"/hole":<n>}` stands for `<n>` holes (a positive integer); adjacent runs merge. |
| An object with no key beginning with `/` | `record`, with the keys as written. |
| `{"/object":<object>}` | `record`, with the inner object's keys taken literally (even ones beginning with `/`) and its values read normally. |
| `{"/quote":<value>}` | The value read literally: objects become records with their keys as written, arrays become arrays, and nothing is a tagged form or a hole marker. |
| `{"/<Tag>":<state>}`, `<Tag>` a standard type | The corresponding type, from its state; see the next table. |
| `{"/<Tag>":<state>}`, any other well-formed tag | `instance` with that tag and the state, read normally, as its payload. |

A tag is an uppercase ASCII letter, then ASCII letters and digits, then `@`,
then a decimal version of at least 1 with no leading zero: `Bytes@1`,
`Abc123@1234`. Any other key beginning with `/` is a reserved-form violation
and is refused: a bare `/`, a key that is not a tag (`/bytes@1`, `/Bytes@0`,
`/Bytes@01`, `/ Bytes@1`), a reserved key in an object that has other keys,
`/hole` anywhere but directly inside an array or with a count that is not a
positive integer, and `/object` over anything but an object.

The standard types and their states, exactly as the wire format defines them:

| Tag | State | `FabricValue` |
|-----|-------|---------------|
| `Undefined@1` | `null`, and nothing else | `undefined` |
| `Symbol@1` | a string | `symbol` |
| `SpecialNumber@1` | one of `"-0"`, `"NaN"`, `"+Infinity"`, `"-Infinity"` | `float` |
| `BigInt@1` | base64url of the minimal two's-complement big-endian bytes | `integer` |
| `EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, `DurationDay@1` | as `BigInt@1` | the temporal type |
| `Bytes@1` | base64url, possibly empty | `bytes` |
| `Hash@1` | `{"tag":<string>,"hash":<base64url>}`, the hash non-empty | `hash` |
| `KeyPair@1` | `{"algorithm":<non-empty string>,"publicKey":<base64url>,"privateKey":<base64url>}` | `keyPair` |
| `RegExp@1` | `{"source":<string>,"flags":<string>,"flavor":<string>}` | `regExp` |
| `Unavailable@1` | `{"reason":<string>}`, with `"errorKind"` exactly when the reason is `"error"` and `"errorMessage"` only then and optionally; the vocabularies are the [`unavailable`](./datatypes/unavailable.md) type's | `unavailable` |

A state of the wrong shape, with a missing or extra property, or with a value
outside its vocabulary is refused. Base64url states accept standard base64's
`=` padding (and only correct padding) but not the standard base64 characters
`+` and `/`, nor non-canonical trailing bits, nor a length one more than a
multiple of four. An integer state must be at least one byte and must be
minimal: no leading `0x00` or `0xff` byte the sign does not need.

The Fabric data model's own instance types, `Link@1`, `Map@1`, `Set@1`,
`Error@1`, and `Problematic@1`, are not standard types here: they read as
instances with those tags, like any other tag, and write back the same way.

## Writing

An implementation writes exactly one text for a given value, the canonical
text that section 11 of the wire-format specification defines: `fvj1:` and
then JSON with no whitespace, by this mapping. The choice between `/quote` and
`/object` for a record with a key beginning with `/` is the one section 6 of
that specification requires, not a preference.

| `FabricValue` | JSON |
|---------------|------|
| `null`, `boolean` | `null`, `true`, `false` |
| `string` | a JSON string; see below for the escaping |
| `float`, finite and not negative zero | a JSON number, in the same shortest round-trip digits as the [value syntax](./datatypes/float.md) writes, without that syntax's trailing dot: `42`, `0.1`, `1e+21`, `5e-324` |
| `float`, otherwise | `{"/SpecialNumber@1":"-0"}`, `"NaN"`, `"+Infinity"`, or `"-Infinity"` |
| `integer` | `{"/BigInt@1":<base64url>}`, unpadded |
| the temporal types | likewise, under `EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, `DurationDay@1` |
| `undefined` | `{"/Undefined@1":null}` |
| `symbol` | `{"/Symbol@1":<string>}` |
| `bytes` | `{"/Bytes@1":<base64url>}` |
| `hash` | `{"/Hash@1":{"hash":<base64url>,"tag":<string>}}` |
| `keyPair` | `{"/KeyPair@1":{"algorithm":...,"privateKey":...,"publicKey":...}}` |
| `regExp` | `{"/RegExp@1":{"flags":...,"flavor":...,"source":...}}` |
| `unavailable` | `{"/Unavailable@1":{...}}` with `errorKind` and `errorMessage` present only when the value carries them, then `reason` |
| `array` | a JSON array, each run of holes as one `{"/hole":<n>}` |
| `record`, no key beginning with `/` | a JSON object |
| `record`, some key beginning with `/`, and every value in it (recursively) a `null`, boolean, string, finite non-negative-zero float, record, or hole-free array | `{"/quote":<the record as plain JSON>}` |
| `record`, some key beginning with `/`, otherwise | `{"/object":<the record as a JSON object, values written normally>}` |
| `instance` | `{"/<tag>":<payload>}` |

Object keys are written in code point order, which is UTF-8 byte order. In a
JSON string, `"` and `\` are escaped as `\"` and `\\`; the control characters
U+0000 through U+001F as `\b`, `\f`, `\n`, `\r`, and `\t` where JSON has
those escapes and as `\u00xx` (lowercase hex) otherwise; a lone surrogate as
`\uxxxx` (lowercase hex); and every other character, including `/`, DEL, and
U+2028, as itself.

An instance can be written only if its tag is a tag by the rule above and is
not one of the standard types in the second table. Writing any other instance
is a [runtime error](./errors.md#fvj1-encoding-errors).
