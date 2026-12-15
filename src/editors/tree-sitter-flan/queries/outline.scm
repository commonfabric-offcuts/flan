(doc_comment) @annotation

(function_declaration
  "fn" @context
  name: (_) @name) @item

(helper_function_declaration
  "static"? @context
  "fn" @context
  name: (_) @name) @item

(method_declaration
  "static"? @context
  "final"? @context
  "public" @context
  name: (_) @name) @item

(constructor_declaration
  "constructor" @name) @item

(class_declaration
  "final"? @context
  "class" @context
  name: (_) @name) @item

(member_class_declaration
  "static"? @context
  "final"? @context
  "class" @context
  name: (_) @name) @item

(export_statement
  "export" @context
  (variable_declaration
    ["const" "let"] @context
    name: (_) @name)) @item

(source_file
  (variable_declaration
    ["const" "let"] @context
    name: (_) @name) @item)

(field_declaration
  "static"? @context
  ["const" "let"] @context
  name: (_) @name) @item
