/**
 * Tree-sitter grammar for the conformance suite's case files.
 *
 * Follows the format that `conformance/README.md` specifies: comment lines,
 * file sections, and commands, each command with its expected output, and
 * optionally what it requires of its host, and its expected stderr and exit
 * status. A command line is read as the
 * shell command it is, closely enough to find the commands it runs and, for
 * `fvi` and `flan`, their options and the program each is given, so that the
 * queries can inject Flan into the program and FVAL1 into the options whose
 * values are values. The grammar is aimed at highlighting rather than
 * validation, so the shell it reads is looser than the shell's own grammar.
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

/**
 * The characters of an unquoted run in a shell word: none of whitespace,
 * quotes, the shell's operators, `$`, `\`, and `=`. A word is a run of parts
 * (this, quoted strings, variables, and so on) with nothing between them.
 */
const UNQUOTED = /[^\s'"`\\|&;<>()$=]+/;

module.exports = grammar({
  name: 'flan_case',

  // Only spaces and tabs are extras: a line break ends a line, which is what
  // the format is made of, except where a command line continues.
  extras: $ => [
    /[ \t]/,
    $.line_continuation,
  ],

  externals: $ => [
    $._content_line,
    $._concat,
    $._raw_string_content,
    $._string_content,
    $._ansi_c_string_content,
    $._error_sentinel,
  ],

  rules: {
    source_file: $ => repeat(choice(
      $._newline,
      seq($.comment, $._newline),
      $.file_section,
      $.command,
    )),

    _newline: _ => /\r?\n/,

    comment: _ => token(seq('#', /[^\r\n]*/)),

    line_continuation: _ => token(/\\\r?\n/),

    //
    // Sections
    //

    file_section: $ => seq(
      field('name', $.file_name),
      token.immediate(':'),
      optional(field('kind', 'values')),
      $._newline,
      $._block,
    ),

    file_name: _ => /[^\s:#$][^\s:]*/,

    command: $ => seq(
      optional(field('requires', $.requirements)),
      field('line', $.command_line),
      field('stdout', $.output),
      optional(field('stderr', $.stderr_output)),
      optional(field('exit', $.exit_status)),
    ),

    // With the space in its token, the word is longer than it is as the name of a
    // file section, and so is taken for this.
    requirements: $ => seq(
      alias(token(/requires[ \t]+/), 'requires'),
      repeat1(field('need', $.need)),
      $._newline,
    ),

    need: _ => /[A-Za-z0-9]+/,

    command_line: $ => seq(
      '$',
      $._list,
      $._newline,
    ),

    output: $ => $._block,

    stderr_output: $ => seq(
      'stderr',
      token.immediate(':'),
      $._newline,
      $._block,
    ),

    exit_status: $ => seq(
      'exit',
      field('status', $.number),
      $._newline,
    ),

    number: _ => /[0-9]+/,

    _block: $ => seq(
      optional(field('content', $.content)),
      field('terminator', $.terminator),
    ),

    content: $ => repeat1($._content_line),

    terminator: $ => seq(
      '--',
      optional(choice(
        'no-newline',
        seq('<', field('reference', $.file_name)),
      )),
      $._newline,
    ),

    //
    // Command lines, as shell
    //

    _list: $ => seq(
      $._command,
      repeat(seq($._operator, $._command)),
      optional(choice(';', '&')),
    ),

    _operator: _ => choice(';', '&', '&&', '||', '|'),

    _command: $ => choice(
      seq(repeat1($.assignment), optional($._invocation)),
      $._invocation,
      $.subshell,
      $.brace_group,
      $.for_statement,
    ),

    _invocation: $ => choice(
      $.fvi_command,
      $.flan_command,
      $.simple_command,
    ),

    simple_command: $ => seq(
      field('name', alias($.word, $.command_name)),
      repeat(choice($._argument, $.redirect)),
    ),

    // `fvi`: options, then the program and its arguments, or with
    // `--load-from=`, only arguments.
    fvi_command: $ => seq(
      field('name', alias('fvi', $.command_name)),
      optional($._fvi_options),
    ),

    _fvi_options: $ => choice(
      seq(choice($.option, $.redirect), optional($._fvi_options)),
      seq($._load_from_option, optional($._loaded_options)),
      seq($.end_of_options, optional($._program_and_arguments)),
      $._program_and_arguments,
    ),

    _loaded_options: $ => choice(
      seq(
        choice($.option, $.redirect, $._load_from_option),
        optional($._loaded_options),
      ),
      seq($.end_of_options, optional($._arguments)),
      $._arguments,
    ),

    _load_from_option: $ => alias($._load_from, $.option),

    _load_from: $ => seq(
      field('name', alias('--load-from=', $.option_name)),
      optional(seq($._concat, field('value', $.option_value))),
    ),

    // `flan`: options, then with `--eval` the program and its arguments, and
    // otherwise the program's path and its arguments.
    flan_command: $ => seq(
      field('name', alias('flan', $.command_name)),
      optional($._flan_options),
    ),

    _flan_options: $ => choice(
      seq(choice($.option, $.redirect), optional($._flan_options)),
      seq($._eval_option, optional($._eval_options)),
      seq($.end_of_options, optional($._arguments)),
      $._arguments,
    ),

    _eval_options: $ => choice(
      seq(
        choice($.option, $.redirect, $._eval_option),
        optional($._eval_options),
      ),
      seq($.end_of_options, optional($._program_and_arguments)),
      $._program_and_arguments,
    ),

    _eval_option: $ => alias($._eval, $.option),

    _eval: $ => field('name', alias('--eval', $.option_name)),

    _program_and_arguments: $ => seq(
      $.program,
      repeat(choice($._argument, $.redirect)),
    ),

    _arguments: $ => seq(
      choice($.word, $.process_substitution),
      repeat(choice($._argument, $.redirect)),
    ),

    _argument: $ => choice(
      $.word,
      $.option,
      $.process_substitution,
    ),

    end_of_options: _ => '--',

    option: $ => seq(
      field('name', $.option_name),
      optional(seq($._concat, field('value', $.option_value))),
    ),

    // Defined before `unquoted`, which also matches a name with no `=`, so
    // that a word which could be either (`--no-read`) is an option.
    option_name: _ => /--?[A-Za-z][A-Za-z0-9-]*=?/,

    option_value: $ => $._word_parts,

    program: $ => $._word_parts,

    assignment: $ => seq(
      field('name', $.variable_name),
      optional(seq($._concat, field('value', $.word))),
    ),

    variable_name: _ => /[A-Za-z_][A-Za-z0-9_]*=/,

    redirect: $ => seq(
      field('operator', $.redirect_operator),
      field('target', choice($.word, $.process_substitution)),
    ),

    redirect_operator: _ => /[0-9]*(<<<|>>|>&|<&|<>|>\||<|>)/,

    subshell: $ => seq('(', $._list, ')', repeat($.redirect)),

    // Read loosely: the shell ends a group only at a `}` after a `;` or a line
    // break.
    brace_group: $ => seq('{', $._list, '}', repeat($.redirect)),

    process_substitution: $ => seq('<(', $._list, ')'),

    command_substitution: $ => seq('$(', $._list, ')'),

    for_statement: $ => seq(
      'for',
      field('variable', alias($.unquoted, $.variable_name)),
      'in',
      repeat($.word),
      ';',
      'do',
      $._list,
      'done',
    ),

    //
    // Words
    //

    word: $ => $._word_parts,

    _word_parts: $ => seq(
      $._word_part,
      repeat(seq($._concat, $._word_part)),
    ),

    _word_part: $ => choice(
      $.unquoted,
      $.raw_string,
      $.string,
      $.ansi_c_string,
      $.variable,
      $.command_substitution,
      $.escape,
      '=',
    ),

    unquoted: _ => UNQUOTED,

    raw_string: $ => seq(
      '\'',
      optional(alias($._raw_string_content, $.string_content)),
      '\'',
    ),

    string: $ => seq(
      '"',
      optional(alias($._string_content, $.string_content)),
      '"',
    ),

    ansi_c_string: $ => seq(
      '$\'',
      optional(alias($._ansi_c_string_content, $.string_content)),
      '\'',
    ),

    variable: _ => /\$([A-Za-z_][A-Za-z0-9_]*|[0-9?#@*!$-]|\{[^}\r\n]*\})/,

    escape: _ => /\\[^\r\n]/,
  },
});
