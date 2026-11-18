import { Fval1Stringifier } from '@this/codec-fval1';
import { FabricString } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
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

  test('tokenizes contents as runs, escapes, continuations, and the close quote, located by code point', () => {
    const tokenizer = contentsOf('"a\u{1f600}b\\u{1f389}\\n\\\n x"');
    const tokens    = [];

    for (let token = tokenizer.next(); token.kind !== 'end'; token = tokenizer.next()) {
      tokens.push(describeToken(token));
    }

    expect(tokens).toStrictEqual([
      'chars:"a\u{1f600}b"="a\u{1f600}b"@1:2',
      'escape:"\\\\u{1f389}"="\u{1f389}"@1:5',
      'escape:"\\\\n"="\\n"@1:14',
      'continuation:"\\\\\\n"=""@1:16',
      'chars:" x"=" x"@2:1',
      'closeQuote:"\\""=null@2:3'
    ]);
  });

  test('a continuation also accepts a carriage return and newline', () => {
    const tokenizer = contentsOf('"a\\\r\nb"');
    const tokens    = [];

    for (let token = tokenizer.next(); token.kind !== 'end'; token = tokenizer.next()) {
      tokens.push(describeToken(token));
    }

    expect(tokens).toStrictEqual([
      'chars:"a"="a"@1:2',
      'continuation:"\\\\\\r\\n"=""@1:3',
      'chars:"b"="b"@2:1',
      'closeQuote:"\\""=null@2:2'
    ]);

    const lone = contentsOf('"a\\\rb"');
    lone.next();
    expect(describeToken(lone.next())).toBe('continuation:"\\\\\\r"=""@1:3');
    expect(describeToken(lone.next())).toBe('chars:"b"="b"@2:1');
  });

  test('reads a raw line break in a run as one newline, however written', () => {
    const run = (literal) => contentsOf(literal).next();

    expect(run('"a\nb"').value).toBe('a\nb');
    expect(run('"a\rb"').value).toBe('a\nb');
    expect(run('"a\r\nb"').value).toBe('a\nb');
    expect(run('"a\n\rb"').value).toBe('a\n\nb');
    expect(run('"\r"').value).toBe('\n');

    // The text of the token keeps what was written, and what follows is
    // located on the next line, as with any line break.
    const tokenizer = contentsOf('"a\r\nb"');
    const token     = tokenizer.next();
    expect(token.text).toBe('a\r\nb');
    expect(describeToken(tokenizer.next())).toBe('closeQuote:"\\""=null@2:2');

    // A pair split between chunks is one newline too.
    const stream = new CharStream(['"a\r', '\nb"'][Symbol.iterator]());
    stream.advance();
    expect(new StringTokenizer(stream).next().value).toBe('a\nb');
  });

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
      ['"one long line, \\\ncontinued"', 'one long line, continued'],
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
      ${'a backslash escape before the break'} | ${'"""\na\\\\\n"""'}                     | ${'a\\\n'}
      ${'carriage returns as line breaks'}     | ${'"""\ra\rb\\\r"""'}                    | ${'a\nb'}
      ${'pairs as line breaks'}                | ${'"""\r\na\r\nb\\\r\n"""'}              | ${'a\nb'}
      ${'text after the closing run'}          | ${'"""\na\n""", 1]'}                     | ${'a\n'}
    `('reads $label', ({ literal, expected }) => {
      expect(literalOf(literal).readString()).toBe(expected);
    });

    test('ends at the closing run, leaving what follows', () => {
      const stream = new CharStream('"""\n  a\n  """, 1]');

      expect(new StringTokenizer(stream).readString()).toBe('a\n');
      expect(stream.peek()).toBe(',');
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
      ${'"""\na\n""""'}             | ${'3:1: A line of a multi-line string begins with 4 quotes; the string opens with 3.'}
      ${'""""\na\n  """""" x'}      | ${'3:3: A line of a multi-line string begins with 6 quotes; the string opens with 4.'}
      ${'"""\n  a\n b\n  """'}      | ${'3:1: A line of a multi-line string is not indented as its closing quotes are.'}
      ${'"""\na\n  b\n  """'}       | ${'2:1: A line of a multi-line string is not indented as its closing quotes are.'}
      ${'"""\n\ta\n  """'}          | ${'2:1: A line of a multi-line string is not indented as its closing quotes are.'}
      ${'"""\n  a\n \\\n  """'}     | ${'3:1: A line of a multi-line string is not indented as its closing quotes are.'}
      ${'"""\n a\\q\n """'}         | ${'2:3: Invalid escape: `\\q`.'}
      ${'"""\na\u{1}b\n"""'}        | ${'2:2: Unescaped control character `\\u{1}` in string.'}
    `('locates the problem with $literal', ({ literal, message }) => {
      expect(() => literalOf(literal).readString()).toThrow(message);
      expect(() => tokensOf(literal)).toThrow(message);
    });
  });

  test('`readString()` requires the stream to be at an opening quote', () => {
    expect(() => literalOf('x"y"').readString()).toThrow(FabrivalArgumentError);
    expect(() => contentsOf('"abc"').readString()).toThrow(FabrivalArgumentError);
  });

  test('locates a problem at its token', () => {
    const cases = [
      ['"a\\q"',        '1:3: Invalid escape: `\\q`.'],
      ['"\\u{}"',       '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u{zz}"',     '1:2: Invalid `\\u{...}` escape.'],
      ['"\\u41"',       '1:2: Expected `{` after `\\u`.'],
      ['"\\u{110000}"', '1:2: Code point out of range: `\\u{110000}`.'],
      ['"abc',          '1:5: Unterminated string.'],
      ['"abc\\',        '1:5: Unterminated string.'],
      ['"a\u{1f600}\\q"', '1:4: Invalid escape: `\\q`.']
    ];

    for (const [literal, message] of cases) {
      expect(() => literalOf(literal).readString()).toThrow(message);
      // Through `ValueTokenizer` too.
      expect(() => tokensOf(literal)).toThrow(message);
    }
  });
});
