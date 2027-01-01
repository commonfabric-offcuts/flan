; Comments
(comment) @comment

; Section headers: a file section's name and kind, the `stderr:` marker, and
; the `requires` and `exit` lines. A terminator's reference names one of the case's files, a
; file section or a file in the case's directory, and is colored as a section's
; name is.
(file_section name: (file_name) @title)
(file_section "values" @keyword)
(terminator reference: (file_name) @title)

"stderr" @keyword
"exit" @keyword
"requires" @keyword
(requirements need: (need) @constant)
(exit_status status: (number) @number)

(terminator
  [
    "--"
    "no-newline"
  ] @punctuation.special)

(terminator "<" @operator)

":" @punctuation.delimiter

; Command lines. A program, and the value of an option which holds a value, are
; injected (see `injections.scm`), and so are not colored here.
(command_line "$" @punctuation.special)

(command_name) @function
(option_name) @attribute
(end_of_options) @attribute

; A string's quotes, and its content where nothing is injected into it.
(raw_string "'" @string)
(string "\"" @string)
(ansi_c_string ["$'" "'"] @string)

(word (_ (string_content) @string))
(program (ansi_c_string (string_content) @string))
(program
  (string (string_content) @string)
  (#match? @string "\\\\"))
(option
  name: (option_name) @_name
  value: (option_value (_ (string_content) @string))
  (#not-match? @_name "^--(tty|read-value)=$"))

(word (escape) @string.escape)
(variable) @variable.special
(assignment name: (variable_name) @variable)
(for_statement variable: (variable_name) @variable)

(redirect_operator) @operator

[
  "|"
  "||"
  "&"
  "&&"
  ";"
] @operator

[
  "for"
  "in"
  "do"
  "done"
] @keyword

[
  "("
  ")"
  "{"
  "}"
  "$("
  "<("
] @punctuation.bracket
