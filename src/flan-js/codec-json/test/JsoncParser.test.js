import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { JsoncParser } from '@this/codec-json';

const compact = (value) =>
  Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);

describe('JsoncParser', () => {
  test.each`
    text                                               | literal
    ${'// c\n1'}                                       | ${'1.0'}
    ${'1 // c'}                                        | ${'1.0'}
    ${'1// c'}                                         | ${'1.0'}
    ${'/* c */ 1'}                                     | ${'1.0'}
    ${'1/* c */'}                                      | ${'1.0'}
    ${'/**/1/**/'}                                     | ${'1.0'}
    ${'[1,/* c */2 // d\n,3]'}                         | ${'[1.0, 2.0, 3.0]'}
    ${'{/* k */"a"/* c */:/* v */1/* e */}'}            | ${'{ a: 1.0 }'}
    ${'{"a": 1 // one\n, "b": 2 /* two */}'}            | ${'{ a: 1.0, b: 2.0 }'}
    ${'/* multi\nline\n*/ [ // x\n ]'}                 | ${'[]'}
    ${'"// not a comment"'}                            | ${'"// not a comment"'}
    ${'"/* nor this */"'}                              | ${'"/* nor this */"'}
    ${'// a\r// b\r\n1'}                               | ${'1.0'}
  `('reads $text as $literal', ({ text, literal }) => {
    const value    = JsoncParser.parseOne(text);
    const expected = Fval1Parser.parseOne(literal);

    expect(value.equals(expected)).toBe(true);
  });

  test.each`
    text               | message
    ${'/* c'}          | ${'1:1: Unterminated block comment.'}
    ${'[1, /* c'}      | ${'1:5: Unterminated block comment.'}
    ${'/ 1'}           | ${'1:1: Unexpected character: `/`.'}
    ${'[1,] // c'}     | ${'1:4: Unexpected token `]`; expected a value.'}
    ${'# c\n1'}        | ${'1:1: Unexpected character: `#`.'}
    ${'// c'}          | ${'1:5: Expected a value; found none.'}
  `('throws a syntax error for $text', ({ text, message }) => {
    expect(() => JsoncParser.parseOne(text)).toThrow(message);
  });

  test('allows comments between the values of a stream', () => {
    const values = [...JsoncParser.parseStream('// a\n1 /* b */ 2 // c')];
    expect(values.map(compact)).toStrictEqual(['1.0', '2.0']);
  });

  test('allows a comment where the stream ends', () => {
    expect([...JsoncParser.parseStream('// only')]).toStrictEqual([]);
    expect([...JsoncParser.parseStream('/* only */')]).toStrictEqual([]);
  });

  test('`parseNext()` consumes the comments before a value, and not those after it', () => {
    const text = '// a\n{"a": 1} // d\n';
    const { value, length } = JsoncParser.parseNext(text);

    expect(compact(value)).toBe('{a:1.0}');
    expect(text.slice(length)).toBe(' // d\n');
  });
});
