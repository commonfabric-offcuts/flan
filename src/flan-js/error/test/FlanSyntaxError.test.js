import { Fval1Parser } from '@this/codec-fval1';
import { FlanSyntaxError } from '@this/error';

describe('FlanSyntaxError', () => {
  test('a location may carry the source path, which prefixes the message', () => {
    const error = FlanSyntaxError.expected('a value', { path: 'some/file.txt', line: 2, column: 5 });
    expect(error.message).toBe('some/file.txt:2:5: Expected a value.');
    expect(error.path).toBe('some/file.txt');
    expect(error.line).toBe(2);
    expect(error.column).toBe(5);

    const pathless = FlanSyntaxError.expected('a value', { line: 2, column: 5 });
    expect(pathless.message).toBe('2:5: Expected a value.');
    expect(pathless.path).toBeNull();

    expect(() => Fval1Parser.parseOne('[1', 'in.txt')).toThrow('in.txt:1:3: Expected `,` or `]`.');
    expect(() => Fval1Parser.parseOne('[1')).toThrow('1:3: Expected `,` or `]`.');
  });

  test('shows its path as it is but for the characters which are not graphic', () => {
    const error = FlanSyntaxError.expected('a value',
      { path: 'a\x1b[31m\ud800 "b"', line: 2, column: 5 });

    expect(error.message).toBe('a\\u{1b}[31m\\u{d800} "b":2:5: Expected a value.');
    expect(error.path).toBe('a\x1b[31m\ud800 "b"');
  });

  // A key, a keyword, or a tag, as itself: as a string's content, without the
  // quotes, every character which is not graphic in a `\u{...}` escape.
  test.each`
    make                                                                   | expected
    ${(l) => FlanSyntaxError.duplicateKey('a"\t\x1b\x9b\u2028\ufeff\ud800', l)} | ${'Duplicate key: `a\\"\\t\\e\\u{9b,2028,feff,d800}`.'}
    ${(l) => FlanSyntaxError.keywordArgTwice('k\x1bk', l)}                 | ${'Cannot give the keyword argument `k\\ek` twice.'}
    ${(l) => FlanSyntaxError.keywordArgDeclTwice('k\u2028', l)}            | ${'Cannot declare the keyword argument `k\\u{2028}` twice.'}
    ${(l) => FlanSyntaxError.throwKeyword(['\x9b'], l)}                    | ${'Cannot use `\\u{9b}` in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.'}
    ${(l) => FlanSyntaxError.throwKeyword(['bar', 'foo', '...:'], l)}      | ${'Cannot use `bar`, `foo`, and `...:` in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.'}
    ${(l) => FlanSyntaxError.fvj1NotATypeTag('/\x1b', l)}                  | ${'Reserved key `/\\e` must be a type tag.'}
    ${(l) => FlanSyntaxError.fvj1ReservedKeyAmongOthers('/\ufeff', l)}     | ${'Reserved key `/\\u{feff}` must be the only key of its object.'}
    ${(l) => FlanSyntaxError.fvj1StateExtraProperty('Bytes@1', '\t', l)}   | ${'Bad state for `Bytes@1`: unexpected property `\\t`.'}
    ${(l) => FlanSyntaxError.fvj1StateBase64urlBadCharacter('Bytes@1', '\u2028', l)} | ${'Bad state for `Bytes@1`: Invalid base64url character: `\\u{2028}`.'}
  `('shows what it quotes as itself: $expected', ({ make, expected }) => {
    expect(make({ line: null, column: null }).message).toBe(expected);
  });

  // A token, a character, or a run of the text, as written: as it is, but for
  // the characters which are not graphic, each in a `\u{...}` escape.
  test.each`
    make                                                                   | expected
    ${(l) => FlanSyntaxError.unexpectedCharacter('\x9b', l)}               | ${'Unexpected character: `\\u{9b}`.'}
    ${(l) => FlanSyntaxError.unexpectedCharacter('\u{1f600}', l)}          | ${'Unexpected character: `\u{1f600}`.'}
    ${(l) => FlanSyntaxError.invalidEscape('\t', l)}                       | ${'Invalid escape: `\\\\u{9}`.'}
    ${(l) => FlanSyntaxError.unexpectedTokenAfter('"a\\"\t\u2028\ud800"', 'the value', l)} | ${'Unexpected token `"a\\"\\u{9,2028,d800}"` after the value.'}
    ${(l) => FlanSyntaxError.unexpectedToken('"\x9b"', 'a value', l)}      | ${'Unexpected token `"\\u{9b}"`; expected a value.'}
    ${(l) => FlanSyntaxError.fval1PickleTagOutsideSyntax('"a\ufeff"', l)}  | ${'Cannot use the pickle tag `"a\\u{feff}"` in FVAL1: it is not a valid type tag.'}
  `('shows what it quotes as written: $expected', ({ make, expected }) => {
    expect(make({ line: null, column: null }).message).toBe(expected);
  });

  test('has its message without the location', () => {
    const error = FlanSyntaxError.expected('a value', { path: 'p', line: 2, column: 5 });

    expect(error.catalogMessage).toBe('Expected a value.');
    expect(error.formatName).toBeNull();
  });

  test('`withFormat()` gives the same error with the format', () => {
    const error  = FlanSyntaxError.expected('a value',
      { path: 'p', line: 2, column: 5, valueIndex: 0 });
    const result = FlanSyntaxError.withFormat(error, 'json');

    expect(result).toBeInstanceOf(FlanSyntaxError);
    expect(result.formatName).toBe('json');
    expect(result.message).toBe(error.message);
    expect(result.catalogMessage).toBe(error.catalogMessage);
    expect([result.path, result.line, result.column, result.valueIndex])
      .toEqual(['p', 2, 5, 0]);
    expect(FlanSyntaxError.withFormat(result, 'fval1')).toBe(result);
  });

  test('`withCallSpan()` gives the error the innermost call\'s span', () => {
    const span  = { path: 'p', start: 3, length: 4 };
    const error = FlanSyntaxError.expected('a value', { line: 1, column: 2 });

    expect(error.callSpan).toBeNull();
    expect(FlanSyntaxError.withCallSpan(error, null)).toBe(error);
    expect(error.callSpan).toBeNull();
    expect(FlanSyntaxError.withCallSpan(error, span)).toBe(error);
    expect(error.callSpan).toBe(span);
    FlanSyntaxError.withCallSpan(error, { path: 'p', start: 0, length: 9 });
    expect(error.callSpan).toBe(span);
    expect(error.message).toBe('1:2: Expected a value.');
    expect(FlanSyntaxError.withFormat(error, 'json').callSpan).toBe(span);
  });

  test.each([
    [(l) => FlanSyntaxError.arrayTooLong(9, l)],
    [(l) => FlanSyntaxError.intTooLarge(9, l)],
    [(l) => FlanSyntaxError.nestingTooDeep(9, l)],
    [(l) => FlanSyntaxError.payloadTooLong(9, l)],
    [(l) => FlanSyntaxError.tokenTooLong(9, l)]
  ])('%# is past a limit, so ends the run, with a format too', (make) => {
    const error = make({ line: 1, column: 2 });

    expect(error.endsRun).toBe(true);
    expect(FlanSyntaxError.withFormat(error, 'json').endsRun).toBe(true);
  });

  test('other syntax errors do not end the run', () => {
    const error = FlanSyntaxError.expected('a value', { line: 1, column: 2 });

    expect(error.endsRun).toBe(false);
    expect(FlanSyntaxError.withFormat(error, 'json').endsRun).toBe(false);
  });

  test('factories carry the location and prefix the message with it', () => {
    const error = FlanSyntaxError.expected('`]`', { line: 3, column: 7 });

    expect(error).toBeInstanceOf(FlanSyntaxError);
    expect(error.line).toBe(3);
    expect(error.column).toBe(7);
    expect(error.message).toBe('3:7: Expected `]`.');
  });

  test('`mixedOperators()` names both operators', () => {
    const e = FlanSyntaxError.mixedOperators(
      '??', '==', { line: 1, column: 8, path: null });

    expect(e.message)
      .toBe('1:8: Cannot mix `??` with `==` without parentheses.');
  });

  test('`chainedComparisons()` gives the message', () => {
    const e = FlanSyntaxError.chainedComparisons(
      { line: 1, column: 10, path: null });

    expect(e.message)
      .toBe('1:10: Cannot chain comparison operators.');
  });

  test('`unexpectedTokenAfter()` names the token and what it follows', () => {
    const error = FlanSyntaxError.unexpectedTokenAfter(
      '2', 'the value', { line: 1, column: 3 });

    expect(error.message).toBe('1:3: Unexpected token `2` after the value.');
  });

  test('`trailingComma()` gives the message', () => {
    const error = FlanSyntaxError.trailingComma({ line: 1, column: 6 });

    expect(error.message).toBe('1:6: Trailing comma not allowed.');
  });

  test('`unmatchedCloser()` names the closing delimiter', () => {
    const error =
      FlanSyntaxError.unmatchedCloser(')', { line: 2, column: 5 });

    expect(error.message).toBe('2:5: Unmatched `)`.');
  });

  test('`unexpectedToken()` names the token and what was expected', () => {
    const error = FlanSyntaxError.unexpectedToken(']', '`:`', { line: 1, column: 8 });

    expect(error.message).toBe('1:8: Unexpected token `]`; expected `:`.');
    expect(() => Fval1Parser.parseOne('#Abc@1(1]')).toThrow('1:9: Unexpected token `]`; expected `)`.');
    expect(() => Fval1Parser.parseOne('[1,]')).toThrow('1:3: Trailing comma not allowed.');
    expect(() => Fval1Parser.parseOne('{a}')).toThrow('1:3: Unexpected token `}`; expected `:`.');
    expect(() => Fval1Parser.parseOne('{a')).toThrow('1:3: Expected `:`.');
    expect(() => Fval1Parser.parseOne('1 2')).toThrow('1:3: Unexpected token `2` after the value.');
  });

  test('the parser reports where the problem is', () => {
    let caught = null;

    try {
      Fval1Parser.parseOne('[1,\n  2,\n  3');
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FlanSyntaxError);
    expect(caught.line).toBe(3);
    expect(caught.column).toBe(4);
    expect(caught.message).toBe('3:4: Expected `,` or `]`.');
  });
});
