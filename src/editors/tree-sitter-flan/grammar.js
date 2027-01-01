/**
 * Tree-sitter grammar for Flan.
 *
 * Follows `docs/flan/grammar.md` and `docs/formats/fval1/` as
 * closely as practical for editor syntax highlighting, bracket matching,
 * indentation, and outlining. Where Flan's static grammar enforces semantic
 * restrictions (such as non-mixing operator clusters, argument ordering, or
 * doc-comment placement), this grammar is intentionally looser so valid Flan
 * always parses cleanly without `ERROR` nodes.
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

const PREC = {
  CONDITIONAL: 1,
  VOID_WRANGLER: 2,
  LOGICAL_OR: 3,
  LOGICAL_AND: 4,
  COMPARISON: 5,
  BITWISE_OR: 6,
  BITWISE_XOR: 7,
  BITWISE_AND: 8,
  SHIFT: 9,
  ADD: 10,
  MULTIPLY: 11,
  COERCION: 12,
  POWER: 13,
  UNARY: 14,
  CALL: 16,
  MEMBER: 17,
};

const RESERVED_WORDS = [
  // Values
  'true',
  'false',
  'null',
  'undefined',
  'infinity',
  'nan',
  'void',
  'hole',
  'delete',
  // Statements and keyword forms
  'project',
  'import',
  'export',
  'module',
  'unused',
  'const',
  'let',
  'if',
  'else',
  'block',
  'breaker',
  'while',
  'break',
  'continue',
  'fn',
  'return',
  // Errors as values
  'try',
  'catch',
  'finally',
  'throw',
  // Construction and classes
  'new',
  'class',
  'final',
  'public',
  'static',
  'this',
  'extends',
  'super',
  // Operator words
  'as',
  'instanceof',
];

const CONTEXTUAL_WORDS = [
  'from',
  'constructor',
];

module.exports = grammar({
  name: 'flan',

  word: $ => $.identifier,

  extras: $ => [
    /[ \t\r\n]/,
    $.line_comment,
    $.block_comment,
    $.doc_comment,
  ],

  externals: $ => [
    $._automatic_semicolon,
    $._doc_comment_open,
    $._doc_comment_text,
    $.doc_section_word,
    $.doc_arg_name,
    $._doc_comment_close,
    $._multiline_string_open,
    $._multiline_string_content,
    $._multiline_string_close,
    $._template_open,
    $._multiline_template_open,
    $._template_content,
    $.template_escape,
    $._template_hole_start,
    $._template_directive_marker,
    $._template_close,
    $._multiline_template_close,
    $._error_sentinel,
  ],

  supertypes: $ => [
    $._statement,
    $._expression,
    $._literal,
  ],

  conflicts: $ => [
    [$.break_expression, $._primary],
    [$.presence_expression, $._operand],
  ],

  rules: {
    source_file: $ => repeat($._top_statement),

    _top_statement: $ => choice(
      $.project_statement,
      $.import_statement,
      $.module_export_statement,
      $.export_statement,
      $._statement,
      $.result_statement,
    ),

    //
    // The project, imports, and exports
    //

    project_statement: $ => seq(
      'project',
      field('record', $.record_literal),
      $._semicolon,
    ),

    import_statement: $ => seq(
      'import',
      choice(
        seq(
          '{',
          commaSep1($.import_binding),
          optional(','),
          '}',
        ),
        field('namespace', $._name),
      ),
      'from',
      field('source', $.import_source),
      $._semicolon,
    ),

    import_binding: $ => choice(
      field('name', $._name),
      seq(
        field('key', $.member_name),
        ':',
        field('name', $._name),
      ),
    ),

    import_source: $ => seq(
      field('scheme', $._module_scheme),
      token.immediate(':'),
      optional(field(
        'path',
        alias(
          token.immediate(/[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*/),
          $.module_path,
        ),
      )),
    ),

    module_export_statement: $ => seq(
      'export',
      'module',
      field('name', $._module_name),
      $._semicolon,
    ),

    export_statement: $ => seq(
      'export',
      choice(
        $.variable_declaration,
        $.function_declaration,
        $.class_declaration,
      ),
    ),

    //
    // Statements
    //

    _statement: $ => choice(
      $.variable_declaration,
      $.assignment_statement,
      $.function_declaration,
      $.class_declaration,
      $.optional_statement,
      $.expression_statement,
    ),

    variable_declaration: $ => seq(
      optional('unused'),
      choice(
        seq(
          field('kind', 'const'),
          boundName($, $._name),
          '=',
          field('value', $._expression),
        ),
        seq(
          field('kind', 'let'),
          boundName($, $._name),
          optional(seq(
            '=',
            field('value', $._expression),
          )),
        ),
      ),
      $._semicolon,
    ),

    assignment_statement: $ => seq(
      field('left', $._name),
      choice(
        seq(
          field('operator', '='),
          field('right', choice($._expression, $.optional_value)),
        ),
        seq(
          field('operator', choice(
            '+=', '-=', '*=', '/=', '%=', '**=',
            '<<=', '>>=', '&=', '^=', '|=',
          )),
          field('right', $._expression),
        ),
      ),
      $._semicolon,
    ),

    function_declaration: $ => prec(1, seq(
      optional('unused'),
      'fn',
      field('name', $._name),
      field('args', $.arg_decls),
      optional(field('result_guard', $.result_guard_annotation)),
      choice(
        field('body', $.block),
        seq('=>', field('body', $.result)),
      ),
      $._semicolon,
    )),

    class_declaration: $ => prec(1, seq(
      optional('unused'),
      optional('final'),
      'class',
      field('name', $._name),
      optional(seq('extends', field('superclass', $._class_operand))),
      field('body', $.class_body),
      $._semicolon,
    )),

    optional_statement: $ => seq(
      $.optional_value,
      $._semicolon,
    ),

    expression_statement: $ => seq(
      $._expression,
      $._semicolon,
    ),

    result_statement: $ => seq(
      '=>',
      $.result,
      $._semicolon,
    ),

    result: $ => choice(
      $._expression,
      $.optional_value,
    ),

    //
    // Blocks
    //

    block: $ => seq(
      '{',
      repeat($._statement),
      optional($.result_statement),
      '}',
    ),

    _non_empty_block: $ => seq(
      '{',
      choice(
        seq(repeat1($._statement), optional($.result_statement)),
        $.result_statement,
      ),
      '}',
    ),

    //
    // Classes
    //

    class_body: $ => seq(
      '{',
      repeat($._class_member),
      '}',
    ),

    _class_member: $ => choice(
      $.field_declaration,
      $.constructor_declaration,
      $.method_declaration,
      $.helper_function_declaration,
      $.member_class_declaration,
      $.static_block,
    ),

    field_declaration: $ => seq(
      optional('unused'),
      optional('static'),
      field('kind', choice('const', 'let')),
      boundName($, $._name),
      optional(seq('=', field('value', $._expression))),
      $._semicolon,
    ),

    constructor_declaration: $ => seq(
      'constructor',
      field('args', $.arg_decls),
      field('body', $.block),
      $._semicolon,
    ),

    method_declaration: $ => seq(
      optional('static'),
      optional('final'),
      'public',
      field('name', $.member_name),
      field('args', $.arg_decls),
      optional(field('result_guard', $.result_guard_annotation)),
      choice(
        field('body', $.block),
        seq('=>', field('body', $.result)),
      ),
      $._semicolon,
    ),

    helper_function_declaration: $ => seq(
      optional('unused'),
      optional('static'),
      'fn',
      field('name', $._name),
      field('args', $.arg_decls),
      optional(field('result_guard', $.result_guard_annotation)),
      choice(
        field('body', $.block),
        seq('=>', field('body', $.result)),
      ),
      $._semicolon,
    ),

    member_class_declaration: $ => seq(
      optional('unused'),
      optional('static'),
      optional('final'),
      'class',
      field('name', $._name),
      optional(seq('extends', field('superclass', $._class_operand))),
      field('body', $.class_body),
      $._semicolon,
    ),

    static_block: $ => seq(
      'static',
      field('body', $.block),
      $._semicolon,
    ),

    //
    // Argument declarations
    //

    arg_decls: $ => seq(
      '(',
      commaSep($._arg_decl),
      ')',
    ),

    _arg_decl: $ => choice(
      $.positional_arg_decl,
      $.rest_arg_decl,
      $.keyword_arg_decl,
      $.keyword_rest_arg_decl,
    ),

    positional_arg_decl: $ => choice(
      seq(
        optional('unused'),
        boundName($, $._name),
      ),
      seq(
        boundName($, $.placeholder),
      ),
    ),

    rest_arg_decl: $ => choice(
      seq(
        optional('unused'),
        '...',
        field('name', $._name),
        optional(field('guard',
          alias($.rest_guard_annotation, $.guard_annotation))),
      ),
      seq(
        '...',
        field('name', $.placeholder),
        optional(field('guard',
          alias($.rest_guard_annotation, $.guard_annotation))),
      ),
    ),

    keyword_arg_decl: $ => choice(
      seq(
        optional('unused'),
        field('keyword', $.member_name),
        ':',
        boundName($, $._name),
      ),
      seq(
        field('keyword', $.member_name),
        ':',
        boundName($, $.placeholder),
      ),
      prec(1, seq(
        optional('unused'),
        ':',
        boundName($, $._name),
      )),
    ),

    keyword_rest_arg_decl: $ => choice(
      seq(
        optional('unused'),
        '...',
        ':',
        field('name', $._name),
        optional(field('guard',
          alias($.rest_guard_annotation, $.guard_annotation))),
      ),
      seq(
        '...',
        ':',
        field('name', $.placeholder),
        optional(field('guard',
          alias($.rest_guard_annotation, $.guard_annotation))),
      ),
    ),

    guard_annotation: $ => seq(
      '::',
      field('guard', choice($._name, $.optional_guard)),
    ),

    // A rest argument is never `void`, so its guard has no `?`.
    rest_guard_annotation: $ => seq(
      '::',
      field('guard', $._name),
    ),

    result_guard_annotation: $ => seq(
      '::',
      field('guard', choice($._name, $.optional_guard, $.void_guard)),
    ),

    optional_guard: $ => seq(
      $.optional_marker,
      field('guard', $._name),
    ),

    void_guard: _ => 'void',

    placeholder: _ => '-',

    //
    // Expressions
    //

    _expression: $ => choice(
      $._operand,
      $.binary_expression,
      $.guard_check_expression,
      $.conditional_expression,
      $.if_expression,
      $.named_block_expression,
      $.while_expression,
      $.break_expression,
      $.continue_expression,
      $.return_expression,
      $.function_expression,
      $.class_expression,
      $.try_expression,
      $.throw_expression,
    ),

    if_expression: $ => seq(
      'if',
      '(',
      field('condition', $._expression),
      ')',
      field('consequence', $.block),
      optional(seq(
        'else',
        field('alternative', choice($.block, $.if_expression)),
      )),
    ),

    named_block_expression: $ => seq(
      'block',
      field('label', $._name),
      field('body', $.block),
    ),

    while_expression: $ => seq(
      'while',
      '(',
      field('condition', $._expression),
      ')',
      field('body', $.block),
    ),

    break_expression: $ => prec.right(choice(
      'break',
      seq('break', field('value', $.result)),
      seq('break', field('label', $._name), field('value', $.result)),
    )),

    continue_expression: _ => 'continue',

    return_expression: $ => prec.right(seq(
      'return',
      optional(field('value', $.result)),
    )),

    function_expression: $ => seq(
      'fn',
      optional(field('name', $._name)),
      field('args', $.arg_decls),
      optional(field('result_guard', $.result_guard_annotation)),
      choice(
        field('body', $.block),
        seq('=>', field('body', $.result)),
      ),
    ),

    class_expression: $ => seq(
      optional('final'),
      'class',
      optional(field('name', $._name)),
      optional(seq('extends', field('superclass', $._class_operand))),
      field('body', $.class_body),
    ),

    try_expression: $ => seq(
      'try',
      field('body', $.block),
      optional($.catch_clause),
      optional($.finally_clause),
    ),

    catch_clause: $ => seq(
      'catch',
      optional(seq(
        '(',
        optional('unused'),
        field('arg', $._name),
        ')',
      )),
      field('body', $.block),
    ),

    finally_clause: $ => seq(
      'finally',
      field('body', $.block),
    ),

    throw_expression: $ => choice(
      seq('throw', $.throw_record),
      seq('throw', field('value', $._expression)),
    ),

    throw_record: $ => seq(
      '{',
      field('problem', $._expression),
      repeat(seq(',', $.keyword_argument)),
      '}',
    ),

    conditional_expression: $ => prec.right(PREC.CONDITIONAL, seq(
      field('condition', $._expression),
      '?',
      field('consequence', $._expression),
      ':',
      field('alternative', $._expression),
    )),

    binary_expression: $ => choice(
      prec.right(PREC.VOID_WRANGLER, seq(
        field('left', $._expression),
        field('operator', '??'),
        field('right', $._expression),
      )),
      prec.left(PREC.LOGICAL_OR, seq(
        field('left', $._expression),
        field('operator', '||'),
        field('right', $._expression),
      )),
      prec.left(PREC.LOGICAL_AND, seq(
        field('left', $._expression),
        field('operator', '&&'),
        field('right', $._expression),
      )),
      prec.left(PREC.COMPARISON, seq(
        field('left', $._expression),
        field('operator', choice(
          ':==:', ':!=:', ':<:', ':<=:', ':>:', ':>=:', ':<=>:',
          '==', '!=', '<', '<=', '>', '>=', '<=>',
          'instanceof',
        )),
        field('right', $._expression),
      )),
      prec.left(PREC.BITWISE_OR, seq(
        field('left', $._expression),
        field('operator', '|'),
        field('right', $._expression),
      )),
      prec.left(PREC.BITWISE_XOR, seq(
        field('left', $._expression),
        field('operator', '^'),
        field('right', $._expression),
      )),
      prec.left(PREC.BITWISE_AND, seq(
        field('left', $._expression),
        field('operator', '&'),
        field('right', $._expression),
      )),
      prec.left(PREC.SHIFT, seq(
        field('left', $._expression),
        field('operator', choice('<<', '>>')),
        field('right', $._expression),
      )),
      prec.left(PREC.ADD, seq(
        field('left', $._expression),
        field('operator', choice('+', '-')),
        field('right', $._expression),
      )),
      prec.left(PREC.MULTIPLY, seq(
        field('left', $._expression),
        field('operator', choice('*', '/', '%')),
        field('right', $._expression),
      )),
      prec.left(PREC.COERCION, seq(
        field('left', $._expression),
        field('operator', 'as'),
        field('right', $._expression),
      )),
      prec.right(PREC.POWER, seq(
        field('left', $._expression),
        field('operator', '**'),
        field('right', $._expression),
      )),
    ),

    // The checked expression has no operator, but a number's sign is one here.
    guard_check_expression: $ => seq(
      field('value', choice($._postfixed, $.unary_expression)),
      field('guard', $.guard_annotation),
    ),

    _operand: $ => choice(
      $.unary_expression,
      $._postfixed,
      $.presence_expression,
    ),

    unary_expression: $ => prec(PREC.UNARY, seq(
      field('operator', choice('!', '~', '+', '-')),
      field('argument', $._operand),
    )),

    presence_expression: $ => seq(
      field('operand', choice($._postfixed, $.presence_expression)),
      '?',
    ),

    optional_value: $ => seq(
      $.optional_marker,
      field('value', $._operand),
    ),

    optional_marker: _ => '?',

    _postfixed: $ => choice(
      $._primary,
      $.new_expression,
      $.member_expression,
      $.call_expression,
      $.message_application,
      $.subscript_expression,
      $.slice_expression,
    ),

    new_expression: $ => seq(
      'new',
      field('constructor', $._class_operand),
      field('arguments', $.arguments),
    ),

    // The class which a `new` or an `extends` is of.
    _class_operand: $ => choice(
      $._name,
      $.namespace_ref,
      $.parenthesized_expression,
    ),

    namespace_ref: $ => seq(
      field('namespace', $._name),
      '.',
      field('name', $.member_name),
    ),

    member_expression: $ => prec.left(PREC.MEMBER, seq(
      field('object', $._postfixed),
      '.',
      field('property', $.member_name),
    )),

    call_expression: $ => prec.left(PREC.CALL, seq(
      field('function', $._postfixed),
      field('arguments', $.arguments),
    )),

    message_application: $ => prec.left(PREC.CALL, seq(
      field('target', $._postfixed),
      '(',
      '*',
      field('message', $._expression),
      ')',
    )),

    subscript_expression: $ => prec.left(PREC.MEMBER, seq(
      field('object', $._postfixed),
      '[',
      field('index', $._expression),
      ']',
    )),

    slice_expression: $ => prec.left(PREC.MEMBER, seq(
      field('object', $._postfixed),
      '[',
      optional(field('start', $._expression)),
      field('operator', choice('..', '..!')),
      optional(field('end', $._expression)),
      ']',
    )),

    arguments: $ => seq(
      '(',
      commaSep($._argument),
      ')',
    ),

    _argument: $ => choice(
      $.spread_element,
      $.keyword_spread,
      $.keyword_argument,
      $.optional_value,
      $._expression,
    ),

    spread_element: $ => seq(
      '...',
      $._expression,
    ),

    keyword_spread: $ => seq(
      '...',
      ':',
      $._expression,
    ),

    keyword_argument: $ => choice(
      seq(
        field('name', choice($.member_name, $.parenthesized_expression)),
        ':',
        field('value', choice($.optional_value, $._expression)),
      ),
      seq(
        ':',
        optional(field('optional', $.optional_marker)),
        field('name', $._name),
      ),
    ),

    //
    // Primaries
    //

    _primary: $ => choice(
      $._name,
      $._literal,
      $.template,
      $.parenthesized_expression,
      alias($._non_empty_block, $.block),
      $.breaker_expression,
      $.this,
      $.class_side_expression,
      $.super_expression,
    ),

    parenthesized_expression: $ => seq(
      '(',
      $._expression,
      ')',
    ),

    breaker_expression: $ => seq(
      'breaker',
      field('label', $._name),
    ),

    this: _ => 'this',

    class_side_expression: $ => choice(
      seq('class', '.', field('property', $.member_name)),
      seq('class', '(', '*', field('message', $._expression), ')'),
    ),

    super_expression: $ => choice(
      seq('super', field('arguments', $.arguments)),
      seq('super', '.', field('property', $.member_name)),
    ),

    //
    // Templates
    //

    template: $ => choice(
      $._single_line_template,
      $._multiline_template,
    ),

    _single_line_template: $ => seq(
      alias($._template_open, '`'),
      repeat(choice(
        alias($._template_content, $.template_content),
        $.template_escape,
        $.escape_sequence,
        $.template_hole,
      )),
      alias($._template_close, '`'),
    ),

    _multiline_template: $ => seq(
      alias($._multiline_template_open, $.multiline_template_open),
      repeat(choice(
        alias($._template_content, $.template_content),
        $.template_escape,
        $.escape_sequence,
        $.line_continuation,
        $.template_hole,
      )),
      alias($._multiline_template_close, $.multiline_template_close),
    ),

    template_hole: $ => choice(
      seq(
        alias($._template_hole_start, '${'),
        field('value', choice($.optional_value, $._expression)),
        repeat(seq(',', choice($.keyword_spread, $.keyword_argument))),
        '}',
      ),
      seq(
        alias($._template_directive_marker, '$'),
        field(
          'directive',
          alias(token.immediate(/[a-zA-Z_][a-zA-Z0-9_]*/), $.template_directive),
        ),
        token.immediate('{'),
        field('value', choice($.optional_value, $._expression)),
        repeat(seq(',', choice($.keyword_spread, $.keyword_argument))),
        '}',
      ),
    ),

    //
    // Literals (FVAL1 + Flan extensions)
    //

    _literal: $ => choice(
      $.null_literal,
      $.undefined_literal,
      $.void_literal,
      $.boolean_literal,
      $.int_literal,
      $.float_literal,
      $.string,
      $.symbol_literal,
      $.hex_literal,
      $.base64_literal,
      $.char_literal,
      $.quant_literal,
      $.hash_literal,
      $.array_literal,
      $.record_literal,
      $.pickle_literal,
      $.message_literal,
    ),

    null_literal: _ => 'null',
    undefined_literal: _ => 'undefined',
    void_literal: _ => 'void',
    boolean_literal: _ => choice('true', 'false'),

    int_literal: _ => token(choice(
      /0[xX]_?[0-9a-fA-F]([0-9a-fA-F_]*[0-9a-fA-F])?/,
      /0[bB]_?[01]([01_]*[01])?/,
      /0|[1-9]([0-9_]*[0-9])?/,
    )),

    float_literal: _ => choice(
      'infinity',
      'nan',
      token(choice(
        /(0|[1-9]([0-9_]*[0-9])?)\.[0-9]([0-9_]*[0-9])?(_*[eE]_*[+-]?_*[0-9]([0-9_]*[0-9])?)?/,
        /(0|[1-9]([0-9_]*[0-9])?)_*[eE]_*[+-]?_*[0-9]([0-9_]*[0-9])?/,
      )),
    ),

    string: $ => choice(
      $._single_line_string,
      $._multiline_string,
    ),

    _single_line_string: $ => seq(
      '"',
      repeat(choice(
        $.escape_sequence,
        alias(token.immediate(prec(1, /[^"\\\r\n]+/)), $.string_content),
      )),
      token.immediate('"'),
    ),

    _multiline_string: $ => seq(
      alias($._multiline_string_open, $.multiline_string_open),
      repeat(choice(
        alias($._multiline_string_content, $.string_content),
        $.escape_sequence,
        $.line_continuation,
      )),
      alias($._multiline_string_close, $.multiline_string_close),
    ),

    escape_sequence: _ => token.immediate(choice(
      /\\[\\"ntre]/,
      /\\u\{[0-9a-fA-F]+( *, *[0-9a-fA-F]+)*\}/,
    )),

    line_continuation: _ => token.immediate(/\\(\r\n|\n|\r)/),

    symbol_literal: $ => choice(
      token(/@[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*(@[1-9][0-9]*)?/),
      seq('@', $.string),
    ),

    hex_literal: $ => seq(
      alias(token('#0x'), $.byte_prefix),
      '[',
      optional(choice(
        seq(
          field('tag', choice(
            alias($.hex_digits, $.hash_tag),
            alias($.dotted_tag, $.hash_tag),
            alias($.unquoted_tag, $.hash_tag),
            $._quoted_tag,
          )),
          ':',
          repeat($.hex_digits),
        ),
        repeat1($.hex_digits),
      )),
      ']',
    ),

    base64_literal: $ => seq(
      alias(token('#base64'), $.byte_prefix),
      '[',
      optional(choice(
        seq(
          field('tag', choice(
            alias($.base64_digits, $.hash_tag),
            alias($.dotted_tag, $.hash_tag),
            $._quoted_tag,
          )),
          ':',
          repeat($.base64_digits),
        ),
        repeat1($.base64_digits),
      )),
      ']',
    ),

    hex_digits: _ => /[0-9a-fA-F]+/,
    base64_digits: _ => /[A-Za-z0-9_-]+/,

    char_literal: $ => seq(
      alias(token('#char'), $.char_prefix),
      '(',
      field('content', $._expression),
      ')',
    ),

    quant_literal: $ => seq(
      alias(token('#quant'), $.quant_prefix),
      '(',
      field('unit', choice(
        alias($.unquoted_tag, $.quant_unit),
        $._quoted_tag,
        $.parenthesized_expression,
      )),
      ':',
      field('value', $._expression),
      ')',
    ),

    hash_literal: $ => seq(
      alias(token('#hash'), $.hash_prefix),
      '[',
      field('tag', choice(
        alias($.unquoted_tag, $.hash_tag),
        $._quoted_tag,
        $.parenthesized_expression,
      )),
      ':',
      field('blob', $._expression),
      ']',
    ),

    unquoted_tag: _ => /[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*(@[1-9][0-9]*)?/,

    dotted_tag: _ => /([a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+(@[1-9][0-9]*)?|[a-zA-Z_][a-zA-Z0-9_]*@[1-9][0-9]*)/,

    versioned_tag: _ => /[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*@[1-9][0-9]*/,

    // A string that stands for a tag (a pickle's tag, a hash's, or a quant's
    // unit): a node of its own, so that the highlight queries color it as the
    // tag it is and not as a string.
    _quoted_tag: $ => alias($.string, $.quoted_tag),

    pickle_literal: $ => seq(
      field('tag', choice(
        $.pickle_tag,
        seq('#', $._quoted_tag),
        seq('#', $.parenthesized_expression),
      )),
      field('payload', $.pickle_payload),
    ),

    pickle_tag: _ => token(
      /#([a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+(@[1-9][0-9]*)?|[a-zA-Z_][a-zA-Z0-9_]*@[1-9][0-9]*)/,
    ),

    pickle_payload: $ => choice(
      $.parenthesized_expression,
      $.array_literal,
      $.record_literal,
    ),

    message_literal: $ => seq(
      alias(token('#.'), $.message_prefix),
      field('name', choice(
        alias(token.immediate(/[a-zA-Z_][a-zA-Z0-9_]*/), $.member_identifier),
        $._quoted_name,
        $.parenthesized_expression,
      )),
      field('arguments', $.arguments),
    ),

    array_literal: $ => seq(
      '[',
      commaSep($._array_element),
      ']',
    ),

    _array_element: $ => choice(
      $.spread_element,
      $.hole_element,
      $.indexed_element,
      $.optional_value,
      $._expression,
    ),

    hole_element: $ => seq(
      'hole',
      optional(seq('*', field('count', $._expression))),
    ),

    indexed_element: $ => seq(
      field('index', choice($.int_literal, $.parenthesized_expression)),
      ':',
      field('value', choice('hole', $.optional_value, $._expression)),
    ),

    record_literal: $ => seq(
      '{',
      commaSep($._record_entry),
      '}',
    ),

    _record_entry: $ => choice(
      $.spread_element,
      $.shorthand_property,
      $.record_property,
    ),

    shorthand_property: $ => seq(
      ':',
      optional(field('optional', $.optional_marker)),
      field('name', $._name),
    ),

    record_property: $ => seq(
      field('key', $.record_key),
      ':',
      field('value', choice($.delete_value, $.optional_value, $._expression)),
    ),

    delete_value: _ => 'delete',

    record_key: $ => choice(
      $._property_identifier,
      $.versioned_tag,
      $.int_literal,
      $._quoted_name,
      $.parenthesized_expression,
    ),

    //
    // Names and identifiers
    //

    _name: $ => choice(
      $.identifier,
      $.contextual_identifier,
      $.ident_form,
    ),

    contextual_identifier: _ => choice(...CONTEXTUAL_WORDS),

    ident_form: $ => seq(
      alias(token('#ident'), '#ident'),
      '(',
      field('name', $._quoted_name),
      ')',
    ),

    member_name: $ => choice(
      $._member_identifier,
      $._quoted_name,
    ),

    // A string that stands for a name (a member name, a record key, or the
    // name in an `#ident(...)`): a node of its own, so that the highlight
    // queries color it as the name it is and not as a string.
    _quoted_name: $ => alias($.string, $.quoted_name),

    _member_identifier: $ => choice(
      alias($.identifier, $.member_identifier),
      ...RESERVED_WORDS.map(w => alias(w, $.member_identifier)),
      ...CONTEXTUAL_WORDS.map(w => alias(w, $.member_identifier)),
    ),

    _property_identifier: $ => choice(
      alias($.identifier, $.property_identifier),
      ...RESERVED_WORDS.map(w => alias(w, $.property_identifier)),
      ...CONTEXTUAL_WORDS.map(w => alias(w, $.property_identifier)),
    ),

    _module_scheme: $ => choice(
      alias($.identifier, $.module_scheme),
      ...RESERVED_WORDS.map(w => alias(w, $.module_scheme)),
      ...CONTEXTUAL_WORDS.map(w => alias(w, $.module_scheme)),
    ),

    _module_name: $ => choice(
      alias($.identifier, $.module_path),
      ...RESERVED_WORDS.map(w => alias(w, $.module_path)),
      ...CONTEXTUAL_WORDS.map(w => alias(w, $.module_path)),
    ),

    identifier: _ => /[a-zA-Z_][a-zA-Z0-9_]*/,

    //
    // Comments and statement termination
    //

    line_comment: _ => token(seq('//', /[^\r\n]*/)),

    block_comment: _ => token(seq(
      '/*',
      /[^*]*\*+([^/*][^*]*\*+)*/,
      '/',
    )),

    // A doc comment, whose text the external scanner reads a line at a time,
    // so as to find a function's section of arguments and result: the word
    // of each `* args:` and `* returns:` (a `doc_section_word`), and the name
    // of each entry of `* args:` (a `doc_arg_name`).
    doc_comment: $ => seq(
      $._doc_comment_open,
      repeat(choice(
        $._doc_comment_text,
        $.doc_section_word,
        $.doc_arg_name,
      )),
      $._doc_comment_close,
    ),

    _semicolon: $ => choice(';', $._automatic_semicolon),
  },
});

/**
 * Zero or more comma-separated occurrences of `rule`.
 *
 * @param {RuleOrLiteral} rule
 */
function commaSep(rule) {
  return optional(commaSep1(rule));
}

/**
 * One or more comma-separated occurrences of `rule`.
 *
 * @param {RuleOrLiteral} rule
 */
function commaSep1(rule) {
  return seq(rule, repeat(seq(',', rule)));
}

/**
 * A name which an argument or a declaration binds, and its guard, if it has
 * one. The `?` of one which may be `void` is before the name where there is no
 * guard, and otherwise before the guard (an `optional_guard`).
 *
 * @param {GrammarSymbols<string>} $ The grammar's symbols.
 * @param {RuleOrLiteral} name The name's rule.
 */
function boundName($, name) {
  return choice(
    seq(
      optional(field('optional', $.optional_marker)),
      field('name', name),
    ),
    seq(
      field('name', name),
      field('guard', $.guard_annotation),
    ),
  );
}
