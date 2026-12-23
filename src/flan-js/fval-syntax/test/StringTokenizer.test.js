import { Fval1Stringifier } from '@this/codec-fval1';
import { FabricString } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { CharStream } from '@this/lexer';

import { StringTokenizer } from '#p/StringTokenizer';
import { ValueTokenizer } from '#x/ValueTokenizer';

const tokensOf = (text) => {
  const tokenizer = new ValueTokenizer(new CharStream(text));
  const result    = [];

  for (;;) {
    const token = tokenizer.next();
    result.push(token);
    if (token.kind === 'end') {
      return result;
    }
  }
};

describe('StringTokenizer', () => {
  /**
   * Makes a tokenizer positioned just past the opening quote of the given
   * literal text.
   *
   * @param {string} literal The literal, starting with `"`.
   * @returns {StringTokenizer} The tokenizer.
   */
  const contentsOf = (literal) => {
    const stream = new CharStream(literal);
    stream.advance(); // The opening quote.
    return new StringTokenizer(stream);
  };

  /**
   * Makes a tokenizer positioned at the opening quote of the given literal
   * text, as `readString()` expects.
   *
   * @param {string} literal The literal, starting with `"`.
   * @returns {StringTokenizer} The tokenizer.
   */
  const literalOf = (literal) => new StringTokenizer(new CharStream(literal));

  const quote = (text) => (text === null)
    ? 'null'
    : Fval1Stringifier.stringify(
      new FabricString(text), Fval1Stringifier.COMPACT);

  const describeToken = (token) => `${token.kind}:${quote(token.text)}=${quote(token.value)}@${token.location.line}:${token.location.column}`;

  test('tokenizes an escape of more than one code point as one escape', () => {
    const tokenizer = contentsOf('"a\\u{41, 42}b"');
    const tokens    = [];

    for (let token = tokenizer.next(); token.kind !== 'end'; token = tokenizer.next()) {
      tokens.push(describeToken(token));
    }

    expect(tokens).toStrictEqual([
      'chars:"a"="a"@1:2',
      'escape:"\\\\u{41, 42}"="AB"@1:3',
      'chars:"b"="b"@1:13',
      'closeQuote:"\\""=null@1:14'
    ]);
  });

  test('tokenizes contents as runs, escapes, and the close quote, located by code point', () => {
    const tokenizer = contentsOf('"a\u{1f600}b\\u{1f389}\\n\t x"');
    const tokens    = [];

    for (let token = tokenizer.next(); token.kind !== 'end'; token = tokenizer.next()) {
      tokens.push(describeToken(token));
    }

    expect(tokens).toStrictEqual([
      'chars:"a\u{1f600}b"="a\u{1f600}b"@1:2',
      'escape:"\\\\u{1f389}"="\u{1f389}"@1:5',
      'escape:"\\\\n"="\\n"@1:14',
      'chars:"\\t x"="\\t x"@1:16',
      'closeQuote:"\\""=null@1:19'
    ]);
  });

  test.each`
    literal        | message
    ${'"a\nb"'}    | ${'1:3: Unterminated string.'}
    ${'"a\rb"'}    | ${'1:3: Unterminated string.'}
    ${'"a\r\nb"'}  | ${'1:3: Unterminated string.'}
    ${'"\n"'}      | ${'1:2: Unterminated string.'}
    ${'"a\\\nb"'}  | ${'1:3: Unterminated string.'}
    ${'"a\\\rb"'}  | ${'1:3: Unterminated string.'}
  `('throws a syntax error where the line of a single-line string ends: $message', ({ literal, message }) => {
    const tokenizer = contentsOf(literal);

    expect(() => {
      for (let token = tokenizer.next(); token.kind !== 'closeQuote';) {
        token = tokenizer.next();
      }
    }).toThrow(message);
    expect(() => literalOf(literal).readString()).toThrow(message);
    expect(() => tokensOf(literal)).toThrow(message);
  });

  // Each a literal, and its text in the form which `FlanText` defines.
  test('`readString()` decodes a whole literal', () => {
    const cases = [
      ['""', ''],
      ['"I am stringy!"', 'I am stringy!'],
      ['"quote\\"inside and back\\\\slash"', 'quote"inside and back\\slash'],
      ['"tab\\there, newline\\nthere, cr\\rhere"', 'tab\there, newline\nthere, cr\rhere'],
      ['"esc\\ehere"', 'esc\x1bhere'],
      ['"\u{e9} and \u{1f389} written directly"', '\u{e9} and \u{1f389} written directly'],
      ['"\\u{e9} and \\u{1f389} written as escapes"', '\u{e9} and \u{1f389} written as escapes'],
      ['"a\\u{0}b\\u{dfff}c"', 'a\u{0}b\udfffc'],
      ['"\\u{41,42}"', 'AB'],
      ['"\\u{41 , 42,  43}x"', 'ABCx'],
      ['"\\u{d83d, de00}"', '\ud83d\uffff\ude00'],
      ['"\\u{d83d}\\u{de00}"', '\ud83d\uffff\ude00'],
      ['"\\u{d83d, ffff}\\u{de00}"', '\ud83d\uffff\uffff\ude00'],
      ['"\\u{0,dfff}\\u{41}"', '\u{0}\udfffA'],
      ['"x" trailing', 'x']
    ];

    for (const [literal, expected] of cases) {
      expect(literalOf(literal).readString()).toBe(expected);
    }
  });

  describe('`readString()` on a multi-line string', () => {
    test.each`
      label                                    | literal                                  | expected
      ${'one line'}                            | ${'"""\nabc\n"""'}                       | ${'abc\n'}
      ${'no lines'}                            | ${'"""\n"""'}                            | ${''}
      ${'an empty line'}                       | ${'"""\n\n"""'}                          | ${'\n'}
      ${'several lines'}                       | ${'"""\na\nb\n\nc\n"""'}                 | ${'a\nb\n\nc\n'}
      ${'a suppressed last newline'}           | ${'"""\na\nb\\\n"""'}                    | ${'a\nb'}
      ${'a suppressed inner newline'}          | ${'"""\na\\\nb\n"""'}                    | ${'ab\n'}
      ${'only a suppressed newline'}           | ${'"""\n\\\n"""'}                        | ${''}
      ${'the closing indentation taken off'}   | ${'"""\n  a\n    b\n  """'}              | ${'a\n  b\n'}
      ${'tabs as indentation'}                 | ${'"""\n\ta\n\t\tb\n\t"""'}              | ${'a\n\tb\n'}
      ${'no indentation, so all is content'}   | ${'"""\n  a\n"""'}                       | ${'  a\n'}
      ${'trailing whitespace kept'}            | ${'"""\n  a \t\n  """'}                  | ${'a \t\n'}
      ${'a short blank line'}                  | ${'"""\n    a\n\n  \n    """'}           | ${'a\n\n\n'}
      ${'a long blank line'}                   | ${'"""\n  a\n     \n  """'}              | ${'a\n   \n'}
      ${'a blank line of other whitespace'}    | ${'"""\n  a\n\t\t\t\n  """'}             | ${'a\n\n'}
      ${'quotes within a line'}                | ${'"""\na "b" ""c"" """d""" """"\n"""'}  | ${'a "b" ""c"" """d""" """"\n'}
      ${'fewer quotes beginning a line'}       | ${'"""\n""\n  "x\n"""'}                  | ${'""\n  "x\n'}
      ${'an escaped quote beginning a line'}   | ${'"""\n\\""""\n"""'}                    | ${'""""\n'}
      ${'four quotes'}                         | ${'""""\n"""\n  """x\n""""'}             | ${'"""\n  """x\n'}
      ${'five quotes'}                         | ${'"""""\n""""\n"""""'}                  | ${'""""\n'}
      ${'escapes'}                             | ${'"""\na\\tb\\u{e9}\\\\\\e\\n\\r\n"""'} | ${'a\tb\u{e9}\\\x1b\n\r\n'}
      ${'an escape of a run'}                  | ${'"""\na\\u{41, 42}"\n"""'}             | ${'aAB"\n'}
      ${'a backslash escape before the break'} | ${'"""\na\\\\\n"""'}                     | ${'a\\\n'}
      ${'carriage returns as line breaks'}     | ${'"""\ra\rb\\\r"""'}                    | ${'a\nb'}
      ${'pairs as line breaks'}                | ${'"""\r\na\r\nb\\\r\n"""'}              | ${'a\nb'}
      ${'text after the closing run'}          | ${'"""\na\n""", 1]'}                     | ${'a\n'}
      ${'a dash before the closing run'}       | ${'"""\na\nb\n-"""'}                    | ${'a\nb'}
      ${'a dash after one line'}               | ${'"""\nabc\n-"""'}                     | ${'abc'}
      ${'a dash after an empty line'}          | ${'"""\n\n-"""'}                        | ${''}
      ${'a dash after a line and an empty one'} | ${'"""\na\n\n-"""'}                    | ${'a\n'}
      ${'a dash at the closing indentation'}   | ${'"""\n  a\n    b\n  -"""'}             | ${'a\n  b'}
      ${'a dash after tabs'}                   | ${'"""\n\ta\n\t\tb\n\t-"""'}             | ${'a\n\tb'}
      ${'a dash after a joined line'}          | ${'"""\na\\\nb\n-"""'}                  | ${'ab'}
      ${'a dash after a line of spaces'}       | ${'"""\n  a\n     \n  -"""'}             | ${'a\n   '}
      ${'a dash and four quotes'}              | ${'""""\n"""\n-"""\n-""""'}             | ${'"""\n-"""'}
      ${'a dash and fewer quotes in a line'}   | ${'"""\n-""\n  -"x\n-\n"""'}             | ${'-""\n  -"x\n-\n'}
      ${'a dash, a space, and quotes'}         | ${'"""\n- """\n"""'}                    | ${'- """\n'}
      ${'an escaped quote after a dash'}       | ${'"""\n-\\"""\n"""'}                  | ${'-"""\n'}
      ${'a dash with carriage returns'}        | ${'"""\ra\rb\r-"""'}                    | ${'a\nb'}
      ${'a dash with pairs'}                   | ${'"""\r\na\r\nb\r\n-"""'}              | ${'a\nb'}
      ${'text after a dash and the run'}       | ${'"""\na\n-""", 1]'}                    | ${'a'}
    `('reads $label', ({ literal, expected }) => {
      expect(literalOf(literal).readString()).toBe(expected);
    });

    test('ends at the closing run, leaving what follows', () => {
      const stream = new CharStream('"""\n  a\n  """, 1]');

      expect(new StringTokenizer(stream).readString()).toBe('a\n');
      expect(stream.peek()).toBe(',');
    });

    test('ends at a closing run with a dash, leaving what follows', () => {
      const stream = new CharStream('"""\n  a\n  -""", 1]');

      expect(new StringTokenizer(stream).readString()).toBe('a');
      expect(stream.peek()).toBe(',');
    });

    test('reads one with a dash whose line breaks fall between chunks', () => {
      const text   = '"""\r\n  a\r\n  b\r\n  -"""';
      const chunks = [...text].map((ch) => ch);
      const stream = new CharStream(chunks[Symbol.iterator]());

      expect(new StringTokenizer(stream).readString()).toBe('a\nb');
    });

    test('reads one through `ValueTokenizer`, as a string and as a symbol', () => {
      const [string, comma, symbol] = tokensOf('"""\n  a\n  """, @"""\nb\\\n"""');

      expect(string.kind).toBe('string');
      expect(string.value).toBe('a\n');
      expect(comma.text).toBe(',');
      expect(symbol.kind).toBe('symbol');
      expect(symbol.value).toBe('b');
    });

    test('reads one whose line breaks fall between chunks', () => {
      const text   = '"""\r\n  a\r\n  b\\\r\n  """';
      const chunks = [...text].map((ch) => ch);
      const stream = new CharStream(chunks[Symbol.iterator]());

      expect(new StringTokenizer(stream).readString()).toBe('a\nb');
    });

    test.each`
      literal                       | message
      ${'"""abc\n"""'}              | ${'1:4: Expected a line break after the opening quotes of a multi-line string.'}
      ${'""" \n"""'}                | ${'1:4: Expected a line break after the opening quotes of a multi-line string.'}
      ${'"""abc"""'}                | ${'1:4: Expected a line break after the opening quotes of a multi-line string.'}
      ${'"""'}                      | ${'1:4: Unterminated string.'}
      ${'"""\nabc'}                 | ${'2:4: Unterminated string.'}
      ${'"""\nabc\n'}               | ${'3:1: Unterminated string.'}
      ${'"""\nabc\n  '}             | ${'3:3: Unterminated string.'}
      ${'"""\nabc\\'}               | ${'2:4: Unterminated string.'}
      ${'""""\nabc\n"""'}           | ${'3:4: Unterminated string.'}
      ${'"""\na\n""""'}             | ${'3:1: Cannot begin a line of a multi-line string with 4 quotes; the string opens with 3.'}
      ${'""""\na\n  """""" x'}      | ${'3:3: Cannot begin a line of a multi-line string with 6 quotes; the string opens with 4.'}
      ${'"""\n  a\n b\n  """'}      | ${'3:1: A line of a multi-line string must match the indentation of its closing quotes.'}
      ${'"""\na\n  b\n  """'}       | ${'2:1: A line of a multi-line string must match the indentation of its closing quotes.'}
      ${'"""\n\ta\n  """'}          | ${'2:1: A line of a multi-line string must match the indentation of its closing quotes.'}
      ${'"""\n  a\n \\\n  """'}     | ${'3:1: A line of a multi-line string must match the indentation of its closing quotes.'}
      ${'"""\n a\\q\n """'}         | ${'2:3: Invalid escape: `\\q`.'}
      ${'"""\na\\q\n""""'}          | ${'2:2: Invalid escape: `\\q`.'}
      ${'"""\na\\q\n b'}            | ${'2:2: Invalid escape: `\\q`.'}
      ${'"""\n  a\n b\n'}           | ${'4:1: Unterminated string.'}
      ${'"""\n  a\n b\n""""'}       | ${'4:1: Cannot begin a line of a multi-line string with 4 quotes; the string opens with 3.'}
      ${'"""\na\u{1}b\n"""'}        | ${'2:2: Control character `\\u{1}` in a string must be escaped.'}
      ${'"""\n-"""'}                 | ${'2:1: Cannot use `-` to end a multi-line string with no lines.'}
      ${'"""\n  -"""'}               | ${'2:3: Cannot use `-` to end a multi-line string with no lines.'}
      ${'"""\na\\\n-"""'}           | ${'3:1: Cannot use `-` to end a multi-line string whose last line ends with `\\`.'}
      ${'"""\n\\\n-"""'}            | ${'3:1: Cannot use `-` to end a multi-line string whose last line ends with `\\`.'}
      ${'"""\n a\n b\\\n -"""'}     | ${'4:2: Cannot use `-` to end a multi-line string whose last line ends with `\\`.'}
      ${'"""\na\n-""""'}            | ${'3:1: Cannot begin a line of a multi-line string with `-` and 4 quotes; the string opens with 3.'}
      ${'""""\na\n  -"""""" x'}     | ${'3:3: Cannot begin a line of a multi-line string with `-` and 6 quotes; the string opens with 4.'}
      ${'"""\n  a\n b\n  -"""'}     | ${'3:1: A line of a multi-line string must match the indentation of its closing quotes.'}
      ${'"""\n  a\n -""\n  -"""'}   | ${'3:1: A line of a multi-line string must match the indentation of its closing quotes.'}
      ${'""""\nabc\n-"""'}          | ${'3:5: Unterminated string.'}
    `('locates the problem with $literal', ({ literal, message }) => {
      expect(() => literalOf(literal).readString()).toThrow(message);
      expect(() => tokensOf(literal)).toThrow(message);
    });
  });

  test('`readString()` requires the stream to be at an opening quote', () => {
    expect(() => literalOf('x"y"').readString()).toThrow(FlanArgError);
    expect(() => contentsOf('"abc"').readString()).toThrow(FlanArgError);
  });

  test('locates a problem at its token', () => {
    const cases = [
      ['"a\\q"',           '1:3: Invalid escape: `\\q`.'],
      ['"\\u{}"',          '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{zz}"',        '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u41"',          '1:2: Expected `{` after `\\u`.'],
      ['"\\u{110000}"',    '1:2: Code point out of range: `\\u{110000}`.'],
      ['"\\u{41,}"',       '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{41,,42}"',    '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{ 41}"',       '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{41 }"',       '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{41, 42 }"',   '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{41,\t42}"',   '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{41 42}"',     '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{41,42"',      '1:2: Invalid `\\u{...}` escape.'],
      ['"ab\\u{41,}"',     '1:4: Invalid `\\u{...}` escape.'],
      ['"\\u{41,110000}"', '1:2: Code point out of range: `\\u{110000}`.'],
      ['"\\u{110000,zz}"', '1:2: Invalid `\\u{...}` escape.'],
      ['"abc',             '1:5: Unterminated string.'],
      ['"abc\\',           '1:5: Unterminated string.'],
      ['"a\u{1f600}\\q"',  '1:4: Invalid escape: `\\q`.'],
      ['"\\\u{1f600}"',     '1:2: Invalid escape: `\\\u{1f600}`.'],
      ['"\\\t"',            '1:2: Invalid escape: `\\\\u{9}`.'],
      ['"\\\u{200b}"',      '1:2: Invalid escape: `\\\\u{200b}`.'],
      ['"\\\ud800x"',       '1:2: Invalid escape: `\\\\u{d800}`.']
    ];

    for (const [literal, message] of cases) {
      expect(() => literalOf(literal).readString()).toThrow(message);
      // Through `ValueTokenizer` too.
      expect(() => tokensOf(literal)).toThrow(message);
    }
  });
});
