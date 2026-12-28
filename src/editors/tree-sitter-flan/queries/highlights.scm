; Comments
(line_comment) @comment
(block_comment) @comment
(doc_comment) @comment.doc

; In a function's doc comment, the words `args` and `returns` of its section
; of arguments and result, and the name of each argument in its `* args:`,
; colored as the name is in the argument list.
(doc_section_word) @keyword
(doc_arg_name) @variable.parameter

; Identifiers (general first; more specific captures override below). A
; name written `#ident("...")` (an `ident_form`) is colored as the identifier
; would be in its place, as is a string that stands for a member name or a
; record key (a `quoted_name`), rather than as a string.
(identifier) @variable
(contextual_identifier) @variable
(ident_form) @variable

((identifier) @type
  (#match? @type "^[A-Z][a-zA-Z0-9_]*$"))

((ident_form) @type
  (#match? @type "^#ident[ \t]*[(][ \t]*\"[A-Z][a-zA-Z0-9_]*\"[ \t]*[)]$"))

((identifier) @constant
  (#match? @constant "^[A-Z][A-Z0-9_]+$"))

((ident_form) @constant
  (#match? @constant "^#ident[ \t]*[(][ \t]*\"[A-Z][A-Z0-9_]+\"[ \t]*[)]$"))

; Properties, keys, and fields
(property_identifier) @property
(versioned_tag) @property
(record_key (quoted_name) @property)

(member_expression
  property: (member_name
    [(member_identifier) (quoted_name)] @property))

(class_side_expression
  property: (member_name
    [(member_identifier) (quoted_name)] @property))

(super_expression
  property: (member_name
    [(member_identifier) (quoted_name)] @property))

(keyword_argument
  name: (member_name
    [(member_identifier) (quoted_name)] @property))

(keyword_arg_decl
  keyword: (member_name
    [(member_identifier) (quoted_name)] @property))

(import_binding
  key: (member_name
    [(member_identifier) (quoted_name)] @property))

(field_declaration
  name: [(identifier) (ident_form)] @property)

; Argument declarations
(positional_arg_decl
  name: [(identifier) (ident_form)] @variable.parameter)

(rest_arg_decl
  name: [(identifier) (ident_form)] @variable.parameter)

(keyword_arg_decl
  name: [(identifier) (ident_form)] @variable.parameter)

(keyword_rest_arg_decl
  name: [(identifier) (ident_form)] @variable.parameter)

(placeholder) @punctuation.special

(catch_clause
  arg: [(identifier) (ident_form)] @variable.parameter)

; Functions and methods
(function_declaration
  name: [(identifier) (ident_form)] @function)

(function_expression
  name: [(identifier) (ident_form)] @function)

(helper_function_declaration
  name: [(identifier) (ident_form)] @function)

(method_declaration
  name: (member_name
    [(member_identifier) (quoted_name)] @function.method))

(call_expression
  function: [(identifier) (ident_form)] @function)

(call_expression
  function: (member_expression
    property: (member_name
      [(member_identifier) (quoted_name)] @function.method)))

(call_expression
  function: (class_side_expression
    property: (member_name
      [(member_identifier) (quoted_name)] @function.method)))

(call_expression
  function: (super_expression
    property: (member_name
      [(member_identifier) (quoted_name)] @function.method)))

(message_literal
  name: [(member_identifier) (quoted_name)] @function.method)

; Classes and constructors
(class_declaration
  name: [(identifier) (ident_form)] @type)

(class_expression
  name: [(identifier) (ident_form)] @type)

(member_class_declaration
  name: [(identifier) (ident_form)] @type)

(class_declaration
  superclass: [(identifier) (ident_form)] @type)

(class_expression
  superclass: [(identifier) (ident_form)] @type)

(member_class_declaration
  superclass: [(identifier) (ident_form)] @type)

(new_expression
  constructor: [(identifier) (ident_form)] @constructor)

(new_expression
  constructor: (namespace_ref
    name: (member_name
      [(member_identifier) (quoted_name)] @constructor)))

; Labels, modules, and special variables
(named_block_expression
  label: [(identifier) (ident_form)] @label)

(break_expression
  label: [(identifier) (ident_form)] @label)

(breaker_expression
  label: [(identifier) (ident_form)] @label)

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

(string (escape_sequence) @string.escape)
(string (line_continuation) @string.escape)
(template (escape_sequence) @string.escape)
(template (line_continuation) @string.escape)
(template_escape) @string.escape

; A tag. One written as a string (a `quoted_tag`: `#"Odd Tag"(1)`,
; `#quant("a b": 1)`) is colored as the tag it is, rather than as a string, and
; the `#` of a quoted pickle tag is colored with it, as an unquoted one's is
; (the `#` of a computed one, `#(...)`, is punctuation).
(pickle_tag) @type
(hash_tag) @type
(quant_unit) @type
(quoted_tag) @type
(pickle_literal "#" @type tag: (quoted_tag))
(template_directive) @attribute

(byte_prefix) @punctuation.special
(char_prefix) @punctuation.special
(quant_prefix) @punctuation.special
(hash_prefix) @punctuation.special
(message_prefix) @punctuation.special
(ident_form "#ident" @punctuation.special)
(pickle_literal "#" @punctuation.special tag: (parenthesized_expression))

; Keywords
[
  "project"
  "import"
  "export"
  "module"
  "unused"
  "const"
  "let"
  "fn"
  "class"
  "final"
  "public"
  "static"
  "extends"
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

(import_statement "from" @keyword)
(constructor_declaration "constructor" @keyword)

(delete_value) @keyword

; Guards (arguments, declarations, class members, and results).
; Uses `@type` and `@type.builtin` for compatibility with editors' standard
; theme vocabulary.
(guard_annotation
  guard: [(identifier) (contextual_identifier) (ident_form)] @type)

(result_guard_annotation
  guard: [(identifier) (contextual_identifier) (ident_form)] @type)

(optional_guard
  guard: [(identifier) (contextual_identifier) (ident_form)] @type)

(result_guard_annotation
  guard: (void_guard) @type.builtin)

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
  "::"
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
