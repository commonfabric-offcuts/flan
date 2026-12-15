; Syntactic scopes for editor settings: Zed's `overrides.scm`, whose scope
; names the `not_in` lists of `config.toml`'s auto-closing brackets refer to.
; A line comment's scope is inclusive, so that it reaches the line's end. A
; string that stands for a name or a tag (a `quoted_name` or `quoted_tag`) is a
; string here, as it is to type in; a template's holes are part of its scope.
[
  (line_comment)
  (block_comment)
  (doc_comment)
] @comment.inclusive

[
  (string)
  (quoted_name)
  (quoted_tag)
  (template)
] @string
