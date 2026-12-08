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

  test('has its message without the location', () => {
    const error = FlanSyntaxError.expected('a value', { path: 'p', line: 2, column: 5 });

    expect(error.catalogMessage).toBe('Expected a value.');
    expect(error.format).toBeNull();
  });

  test('`withFormat()` gives the same error with the format', () => {
    const error  = FlanSyntaxError.expected('a value',
      { path: 'p', line: 2, column: 5, valueIndex: 0 });
    const result = FlanSyntaxError.withFormat(error, 'json');

    expect(result).toBeInstanceOf(FlanSyntaxError);
    expect(result.format).toBe('json');
    expect(result.message).toBe(error.message);
    expect(result.catalogMessage).toBe(error.catalogMessage);
    expect([result.path, result.line, result.column, result.valueIndex])
      .toEqual(['p', 2, 5, 0]);
    expect(FlanSyntaxError.withFormat(result, 'fval1')).toBe(result);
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

  test('`chainedInstanceTests()` gives the message', () => {
    const e = FlanSyntaxError.chainedInstanceTests(
      { line: 1, column: 18, path: null });

    expect(e.message).toBe('1:18: Cannot chain `instanceof`.');
  });

  test('`unexpectedTokenAfter()` names the token and what it follows', () => {
    const error = FlanSyntaxError.unexpectedTokenAfter(
      '2', 'the value', { line: 1, column: 3 });

    expect(error.message).toBe('1:3: Unexpected token `2` after the value.');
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
    expect(() => Fval1Parser.parseOne('[1,]')).toThrow('1:4: Unexpected token `]`; expected a value.');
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
