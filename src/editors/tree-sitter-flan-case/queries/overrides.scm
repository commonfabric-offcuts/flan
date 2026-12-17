; Syntactic scopes for editor settings: Zed's `overrides.scm`, whose scope
; names the `not_in` lists of `config.toml`'s auto-closing brackets refer to.
; A comment's scope is inclusive, so that it reaches the line's end.
(comment) @comment.inclusive

[
  (raw_string)
  (string)
  (ansi_c_string)
] @string
