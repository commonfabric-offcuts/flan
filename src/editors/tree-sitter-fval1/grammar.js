/**
 * Tree-sitter grammar for FVAL1 (Fabric Value syntax, version 1).
 *
 * Follows `docs/formats/fval1/README.md` and the FVAL1 syntax sections
 * of the types' classes, in `src/flan-system/skeletons/core/base/`. Handles
 * value streams with optional `fval1:` prefixes, signed number tokens (so `1-1`
 * and `1+1` are two adjacent values), adjacent structured values (`[1][2]`), and
 * all FVAL1 literal types.
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

const VALUE_KEYWORDS = [
  'null',
  'undefined',
  'true',
  'false',
  'infinity',
  'nan',
  'hole',
];

module.exports = grammar({
  name: 'fval1',

  word: $ => $.identifier,

  extras: $ => [
    /[ \t\r\n]/,
    $.line_comment,
    $.block_comment,
  ],

  externals: $ => [
    $._multiline_string_open,
    $._multiline_string_content,
    $._multiline_string_close,
    $._error_sentinel,
  ],

  supertypes: $ => [
    $._value,
  ],

  rules: {
    document: $ => repeat($.top_value),

    top_value: $ => seq(
      optional($.format_prefix),
      $._value,
    ),

    format_prefix: _ => token('fval1:'),

    _value: $ => choice(
      $.null_literal,
      $.undefined_literal,
      $.boolean_literal,
      $.int_literal,
      $.float_literal,
      $.string,
      $.symbol_literal,
      $.hex_literal,
      $.base64_literal,
      $.char_literal,
      $.quant_literal,
      $.array_literal,
      $.record_literal,
      $.pickle_literal,
      $.message_literal,
    ),

    null_literal: _ => 'null',
    undefined_literal: _ => 'undefined',
    boolean_literal: _ => choice('true', 'false'),

    int_literal: _ => token(choice(
      /[+-]?0[xX]_?[0-9a-fA-F]([0-9a-fA-F_]*[0-9a-fA-F])?/,
      /[+-]?0[bB]_?[01]([01_]*[01])?/,
      /[+-]?(0|[1-9]([0-9_]*[0-9])?)/,
    )),

    float_literal: _ => choice(
      'infinity',
      'nan',
      token(/[+-]infinity/),
      token(choice(
        /[+-]?(0|[1-9]([0-9_]*[0-9])?)\.[0-9]([0-9_]*[0-9])?(_*[eE]_*[+-]?_*[0-9]([0-9_]*[0-9])?)?/,
        /[+-]?(0|[1-9]([0-9_]*[0-9])?)_*[eE]_*[+-]?_*[0-9]([0-9_]*[0-9])?/,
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
      field('content', choice($.string, $.symbol_literal, $.int_literal)),
      ')',
    ),

    quant_literal: $ => seq(
      alias(token('#quant'), $.quant_prefix),
      '(',
      field('unit', choice(
        alias($.unquoted_tag, $.quant_unit),
        $._quoted_tag,
      )),
      ':',
      field('value', choice($.int_literal, $.float_literal)),
      ')',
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
      )),
      field('payload', $.pickle_payload),
    ),

    pickle_tag: _ => token(
      /#([a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+(@[1-9][0-9]*)?|[a-zA-Z_][a-zA-Z0-9_]*@[1-9][0-9]*)/,
    ),

    pickle_payload: $ => choice(
      seq('(', $._value, ')'),
      $.array_literal,
      $.record_literal,
    ),

    message_literal: $ => seq(
      alias(token('#.'), $.message_prefix),
      field('name', choice(
        alias(token.immediate(/[a-zA-Z_][a-zA-Z0-9_]*/), $.member_identifier),
        $._quoted_name,
      )),
      field('arguments', $.message_arguments),
    ),

    message_arguments: $ => seq(
      '(',
      commaSep(choice($.keyword_argument, $._value)),
      ')',
    ),

    keyword_argument: $ => seq(
      field('name', choice($._member_identifier, $._quoted_name)),
      ':',
      field('value', $._value),
    ),

    array_literal: $ => seq(
      '[',
      commaSep(choice($.hole_element, $._value)),
      ']',
    ),

    hole_element: $ => seq(
      'hole',
      optional(seq('*', field('count', $.int_literal))),
    ),

    record_literal: $ => seq(
      '{',
      commaSep($.record_property),
      '}',
    ),

    record_property: $ => seq(
      field('key', $.record_key),
      ':',
      field('value', $._value),
    ),

    record_key: $ => choice(
      $._property_identifier,
      $.versioned_tag,
      $.whole_number,
      $._quoted_name,
    ),

    // A string that stands for a name (a message's name, a keyword
    // argument's, or a record key): a node of its own, so that the highlight
    // queries color it as the name it is and not as a string.
    _quoted_name: $ => alias($.string, $.quoted_name),

    whole_number: _ => token(/0|[1-9][0-9]*/),

    _member_identifier: $ => choice(
      alias($.identifier, $.member_identifier),
      ...VALUE_KEYWORDS.map(w => alias(w, $.member_identifier)),
    ),

    _property_identifier: $ => choice(
      alias($.identifier, $.property_identifier),
      ...VALUE_KEYWORDS.map(w => alias(w, $.property_identifier)),
    ),

    identifier: _ => /[a-zA-Z_][a-zA-Z0-9_]*/,

    line_comment: _ => token(seq('//', /[^\r\n]*/)),

    block_comment: _ => token(seq(
      '/*',
      /[^*]*\*+([^/*][^*]*\*+)*/,
      '/',
    )),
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
