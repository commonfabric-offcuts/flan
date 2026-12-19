; A file section's content, in the language its name's suffix states (see
; "File sections" in `conformance/README.md`). FVJ1 is JSON, and a `values`
; section is written in FVAL1.
((file_section
  name: (file_name) @_name
  content: (content) @injection.content)
  (#match? @_name "\\.fval1?$")
  (#set! injection.language "fval1"))

((file_section
  name: (file_name) @_name
  content: (content) @injection.content)
  (#match? @_name "\\.flan$")
  (#set! injection.language "flan"))

((file_section
  name: (file_name) @_name
  content: (content) @injection.content)
  (#match? @_name "\\.(json|fvj1)$")
  (#set! injection.language "json"))

((file_section
  name: (file_name) @_name
  content: (content) @injection.content)
  (#match? @_name "\\.jsonc$")
  (#set! injection.language "jsonc"))

((file_section
  "values"
  content: (content) @injection.content)
  (#set! injection.language "fval1"))

; The program given to `fvi`, or to `flan` with `--eval`, when it is one
; unquoted or quoted part. A double-quoted one with a backslash in it is left
; alone, since the shell, not Flan, reads the backslash's escape.
((program . (unquoted) @injection.content .)
  (#set! injection.language "flan"))

((program . (raw_string (string_content) @injection.content) .)
  (#set! injection.language "flan"))

((program
  .
  (string (string_content) @injection.content)
  .)
  (#not-match? @injection.content "\\\\")
  (#set! injection.language "flan"))

; The value of `--tty=` (a record) and of `--read-value=` (a value), when it is
; one quoted part, and of `--read-value=` unquoted, as FVAL1.
((option
  name: (option_name) @_name
  value: (option_value
    .
    [
      (raw_string (string_content) @injection.content)
      (string (string_content) @injection.content)
    ]
    .))
  (#match? @_name "^--(tty|read-value)=$")
  (#not-match? @injection.content "\\\\")
  (#set! injection.language "fval1"))

((option
  name: (option_name) @_name
  value: (option_value . (unquoted) @injection.content .))
  (#eq? @_name "--read-value=")
  (#set! injection.language "fval1"))
