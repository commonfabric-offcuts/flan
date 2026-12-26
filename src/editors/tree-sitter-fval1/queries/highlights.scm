; Comments
(line_comment) @comment
(block_comment) @comment

; Format prefix
(format_prefix) @keyword

; Keys, properties, and message names. A string that stands for a name (a
; `quoted_name`) is colored as the name it is, rather than as a string.
(property_identifier) @property
(versioned_tag) @property
(record_key (whole_number) @property)
(record_key (quoted_name) @property)

(message_literal
  name: [(member_identifier) (quoted_name)] @function.method)

(keyword_argument
  name: [(member_identifier) (quoted_name)] @property)

; Literals
(null_literal) @constant.builtin
(undefined_literal) @constant.builtin
(boolean_literal) @boolean

(int_literal) @number
(float_literal) @number
(hex_digits) @number
(base64_digits) @string.special

(string) @string
(symbol_literal) @string.special.symbol
(symbol_literal (string) @string.special.symbol)

(string (escape_sequence) @string.escape)
(string (line_continuation) @string.escape)

; A tag. One written as a string (a `quoted_tag`: `#"Odd Tag"(1)`,
; `#quant("a b": 1)`) is colored as the tag it is, rather than as a string, and
; the `#` of a quoted pickle tag is colored with it, as an unquoted one's is.
(pickle_tag) @type
(hash_tag) @type
(quant_unit) @type
(quoted_tag) @type
(pickle_literal "#" @type tag: (quoted_tag))

(byte_prefix) @punctuation.special
(char_prefix) @punctuation.special
(quant_prefix) @punctuation.special
(message_prefix) @punctuation.special

; Keywords and operators
"hole" @keyword
"*" @operator

; Punctuation
[
  "("
  ")"
  "["
  "]"
  "{"
  "}"
] @punctuation.bracket

[
  ","
  ":"
] @punctuation.delimiter
