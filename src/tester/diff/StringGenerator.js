import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `string`s: every escape class, the control characters, lone
 * and paired surrogates, and characters of every width, and the malformed
 * escapes and the line breaks beside them; and multi-line strings, with
 * their lines, indentation, and runs of quotes, and the malformed ones
 * beside them.
 */
export class StringGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('strings',
      '`string`s with every escape class, control characters, lone '
      + 'surrogates, and characters of every width');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];

    for (const content of [
      '', 'plain', '\\\\', '\\"', '\\n', '\\t', '\\r', '\\e',
      'a\\u{0}b', '\\u{1f}', '\\u{7f}', '\\u{80}', '\\u{9f}', '\\u{a0}',
      '\\u{ad}', '\\u{200b}', '\\u{2028}\\u{2029}', '\\u{feff}', '\\u{fffe}',
      '\\u{FFFF}', '\\u{10ffff}', '\\u{d800}', '\\u{dfff}',
      '\\u{dbff}\\u{dfff}', 'x\\u{d800}y\\u{dc00}', '\\u{dc00}\\u{d800}',
      'é and 🎉 written directly', 'é combined', '漢字 wide',
      'שלום right to left', '\u{1f468}‍\u{1f469}‍\u{1f467}',
      'tab\there', 'x'.repeat(10_000),
      '\\u{1b}[31mred\\u{1b}[0m', '\\u{1b}]0;title\\u{7}'
    ]) {
      result.push(this._prot_item('string', `"${content}"`));
    }

    for (const content of [
      '\\q', '\\u0041', '\\x41', '\\u{}', '\\u{110000}', '\\u{g}',
      'raw\u0001control', 'raw\u007fdel', 'unterminated', '\\',
      'raw\nline break', 'raw\r\nline break', 'raw\rline break',
      'a backslash, \\\nthen a line break'
    ]) {
      result.push(this._prot_item('error', `"${content}`
        + (((content === 'unterminated') || (content === '\\')) ? '' : '"')));
    }

    result.push(this._prot_item('error', '\'single\''));

    for (const lines of [
      ['"""', '"""'],
      ['"""', 'one line', '"""'],
      ['"""', '', '"""'],
      ['"""', 'first', '', '  third', 'no newline\\', '"""'],
      ['"""', 'joined \\', 'lines', '"""'],
      ['  """', '  indented', '    further', ' ', '      ', '  """'],
      ['"""', '\tone tab', '\t\ttwo', '\t"""'],
      ['"""', 'a "b" ""c"" """d"""', '""', '  "x', '\\""""', '"""'],
      ['""""', '"""', '  """ after spaces', '""""'],
      ['"""""', '""""', '"""""'],
      ['"""', '\\t\\r\\e\\u{e9}\\\\ and \\n', 'é 🎉 漢字', '"""'],
      ['"""', 'trailing whitespace \t', '"""'],
      ['"""', 'one line, no newline', '-"""'],
      ['"""', 'first', '', 'last, no newline', '-"""'],
      ['"""', '', '-"""'],
      ['  """', '  indented', '    further', '  -"""'],
      ['"""', '\tone tab', '\t-"""'],
      ['"""', 'joined \\', 'lines', '-"""'],
      ['"""', '-""', '  -"x', '- """', '-\\"""', '"""'],
      ['""""', '-"""', '  -""" after spaces', '-""""']
    ]) {
      result.push(this._prot_item('string', lines.join('\n')));
      result.push(this._prot_item('string', lines.join('\r\n')));
    }

    result.push(this._prot_item('array', [
      '["""', '  in an array', '  """, 1, { a: """', '  in a record',
      '  """ }]'
    ].join('\n')));
    result.push(this._prot_item('array', [
      '["""', '  in an array', '  -""", 1, { a: """', '  in a record',
      '  -""" }]'
    ].join('\n')));
    result.push(this._prot_item('record', [
      '{ """', 'key\\', '""": @"""', 'name\\', '""" }'
    ].join('\n')));

    for (const lines of [
      ['"""after the run', '"""'],
      ['""" ', '"""'],
      ['"""one line"""'],
      ['"""'],
      ['"""', 'unterminated'],
      ['""""', 'closed with three', '"""'],
      ['"""', 'too many', '""""'],
      ['"""', '  indented', ' less', '  """'],
      ['"""', '\tindented otherwise', '  """'],
      ['"""', 'bad \\q escape', '"""'],
      ['"""', 'raw\u0001control', '"""'],
      ['"""', '-"""'],
      ['"""', 'no newline to take\\', '-"""'],
      ['"""', 'too many', '-""""'],
      ['""""', 'closed with a dash and three', '-"""'],
      ['"""', '  indented', ' less', '  -"""']
    ]) {
      result.push(this._prot_item('error', lines.join('\n')));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const pieces = [];
    const length = random.inRange(1, 30);

    for (let i = 0; i < length; i++) {
      const roll = random.below(6);

      if (roll === 0) {
        pieces.push(random.pick(['\\\\', '\\"', '\\n', '\\t', '\\r', '\\e']));
      } else if (roll === 1) {
        pieces.push(`\\u{${random.below(0x110000).toString(16)}}`);
      } else if (roll === 2) {
        pieces.push(`\\u{${(0xd800 + random.below(0x800)).toString(16)}}`);
      } else {
        // A character written directly: any but a surrogate, a control
        // character, `"`, and `\`.
        let c;

        do {
          c = random.chance(0.7)
            ? 0x20 + random.below(0x5f)
            : random.below(0x110000);
        } while ((c < 0x20) || (c === 0x7f) || (c === 0x22) || (c === 0x5c)
          || ((c >= 0xd800) && (c < 0xe000)));

        pieces.push(String.fromCodePoint(c));
      }
    }

    return this._prot_item('string', `"${pieces.join('')}"`);
  }
}
