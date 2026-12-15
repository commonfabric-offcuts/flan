; Comments
(line_comment) @comment
(block_comment) @comment
(doc_comment) @comment.doc

; Identifiers (general first; more specific captures override below)
(identifier) @variable
(contextual_identifier) @variable

((identifier) @type
  (#match? @type "^[A-Z][a-zA-Z0-9_]*$"))

((identifier) @constant
  (#match? @constant "^[A-Z][A-Z0-9_]+$"))

; Properties, keys, and fields
(property_identifier) @property
(versioned_tag) @property

(member_expression
  property: (member_name
    (member_identifier) @property))

(class_side_expression
  property: (member_name
    (member_identifier) @property))

(super_expression
  property: (member_name
    (member_identifier) @property))

(keyword_argument
  name: (member_name
    (member_identifier) @property))

(keyword_parameter
  keyword: (member_name
    (member_identifier) @property))

(import_binding
  key: (member_name
    (member_identifier) @property))

(field_declaration
  name: (identifier) @property)

; Parameters
(positional_parameter
  name: (identifier) @variable.parameter)

(rest_parameter
  name: (identifier) @variable.parameter)

(keyword_parameter
  name: (identifier) @variable.parameter)

(keyword_rest_parameter
  name: (identifier) @variable.parameter)

(placeholder) @punctuation.special

(catch_clause
  parameter: (identifier) @variable.parameter)

; Functions and methods
(function_declaration
  name: (identifier) @function)

(function_expression
  name: (identifier) @function)

(helper_function_declaration
  name: (identifier) @function)

(method_declaration
  name: (member_name
    (member_identifier) @function.method))

(call_expression
  function: (identifier) @function)

(call_expression
  function: (member_expression
    property: (member_name
      (member_identifier) @function.method)))

(call_expression
  function: (class_side_expression
    property: (member_name
      (member_identifier) @function.method)))

(call_expression
  function: (super_expression
    property: (member_name
      (member_identifier) @function.method)))

(message_literal
  name: (member_identifier) @function.method)

; Classes and constructors
(class_declaration
  name: (identifier) @type)

(class_expression
  name: (identifier) @type)

(member_class_declaration
  name: (identifier) @type)

(class_declaration
  superclass: (identifier) @type)

(class_expression
  superclass: (identifier) @type)

(member_class_declaration
  superclass: (identifier) @type)

(new_expression
  constructor: (identifier) @constructor)

(new_expression
  constructor: (namespace_ref
    name: (member_name
      (member_identifier) @constructor)))

; Labels, modules, and special variables
(named_block_expression
  label: (identifier) @label)

(break_expression
  label: (identifier) @label)

(breaker_expression
  label: (identifier) @label)

(module_scheme) @string.special
(module_path) @string.special

(this) @variable.special
(super_expression "super" @variable.special)

; Literals
(null_literal) @constant.builtin
(undefined_literal) @constant.builtin
(void_literal) @constant.builtin
(boolean_literal) @boolean

(int_literal) @number
(float_literal) @number
(hex_digits) @number
(base64_digits) @string.special

(string) @string
(template "`" @string)
(multiline_template_open) @string
(multiline_template_close) @string
(template_content) @string

(symbol_literal) @string.special.symbol
(symbol_literal (string) @string.special.symbol)

(escape_sequence) @string.escape
(template_escape) @string.escape
(line_continuation) @string.escape

(pickle_tag) @type
(hash_tag) @type
(quant_unit) @type
(template_directive) @attribute

(byte_prefix) @punctuation.special
(quant_prefix) @punctuation.special
(message_prefix) @punctuation.special
(ident_form "#ident" @punctuation.special)
(pickle_literal "#" @punctuation.special)

; Keywords
[
  "import"
  "from"
  "export"
  "unused"
  "const"
  "let"
  "fn"
  "class"
  "final"
  "public"
  "static"
  "extends"
  "constructor"
  "if"
  "else"
  "block"
  "breaker"
  "while"
  "break"
  "continue"
  "return"
  "try"
  "catch"
  "finally"
  "throw"
  "new"
  "as"
  "instanceof"
  "hole"
] @keyword

(delete_value) @keyword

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
  ";"
  "."
  ":"
] @punctuation.delimiter

; Operators (after punctuation so ternary `:` and template delimiters override)
[
  "="
  "+="
  "-="
  "*="
  "/="
  "%="
  "**="
  "<<="
  ">>="
  "&="
  "^="
  "|="
  "??"
  "||"
  "&&"
  ":==:"
  ":!=:"
  ":<:"
  ":<=:"
  ":>:"
  ":>=:"
  ":<=>:"
  "=="
  "!="
  "<"
  "<="
  ">"
  ">="
  "<=>"
  "|"
  "^"
  "&"
  "<<"
  ">>"
  "+"
  "-"
  "*"
  "/"
  "%"
  "**"
  "!"
  "~"
  "=>"
  ".."
  "..!"
  "..."
] @operator

(optional_marker) @operator
(presence_expression "?" @operator)
(conditional_expression "?" @operator ":" @operator)

(template_hole
  "${" @punctuation.special
  "}" @punctuation.special)

(template_hole
  "$" @punctuation.special
  "{" @punctuation.special
  "}" @punctuation.special)
