import { FabricInteger } from '#x/data-model';
import { FabrivalError, FabrivalRuntimeError, FabrivalSyntaxError } from '#x/error';
import { Expression } from '#x/expression';
import { ValueParser } from '#x/parser';


describe('error class names', () => {
  test('are stable literals, not derived from the class bindings', () => {
    expect(FabrivalError.NAME).toBe('FabrivalError');
    expect(FabrivalRuntimeError.NAME).toBe('FabrivalRuntimeError');
    expect(FabrivalSyntaxError.NAME).toBe('FabrivalSyntaxError');
    expect(new FabrivalError('x').name).toBe('FabrivalError');
    expect(FabrivalRuntimeError.unknownGetter('x').name).toBe('FabrivalRuntimeError');
    expect(FabrivalSyntaxError.unterminatedString({ line: 1, column: 1 }).name).toBe('FabrivalSyntaxError');
  });
});

describe('FabrivalRuntimeError', () => {
  test('factories make instances of the class', () => {
    const error = FabrivalRuntimeError.indexOutOfRange(5n, 2);

    expect(error).toBeInstanceOf(FabrivalRuntimeError);
    expect(error).toBeInstanceOf(FabrivalError);
    expect(error.message).toBe('Index 5 out of range (length 2).');
  });

  test('`inStep()` prefixes the step and keeps the cause', () => {
    const cause = FabrivalRuntimeError.unsupportedGetter('length', 'integer');
    const error = FabrivalRuntimeError.inStep('.length', cause);

    expect(error.message).toBe('In step `.length`: Cannot get `.length` of a value of type `integer`.');
    expect(error.cause).toBe(cause);
  });

  test('the evaluator wraps the underlying error', () => {
    let caught = null;

    try {
      Expression.parse('value[1]').evaluate(new FabricInteger(1n));
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.cause).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.cause.message).toBe('Cannot index a value of type `integer`.');
  });
});

describe('FabrivalSyntaxError', () => {
  test('a location may carry the source path, which prefixes the message', () => {
    const error = FabrivalSyntaxError.expected('a value', { path: 'some/file.txt', line: 2, column: 5 });
    expect(error.message).toBe('some/file.txt:2:5: Expected a value.');
    expect(error.path).toBe('some/file.txt');
    expect(error.line).toBe(2);
    expect(error.column).toBe(5);

    const pathless = FabrivalSyntaxError.expected('a value', { line: 2, column: 5 });
    expect(pathless.message).toBe('2:5: Expected a value.');
    expect(pathless.path).toBeNull();

    expect(() => ValueParser.parseOne('[1', 'in.txt')).toThrow('in.txt:1:3: Expected `,` or `]`.');
    expect(() => ValueParser.parseOne('[1')).toThrow('1:3: Expected `,` or `]`.');
  });

  test('factories carry the location and prefix the message with it', () => {
    const error = FabrivalSyntaxError.expected('`]`', { line: 3, column: 7 });

    expect(error).toBeInstanceOf(FabrivalSyntaxError);
    expect(error.line).toBe(3);
    expect(error.column).toBe(7);
    expect(error.message).toBe('3:7: Expected `]`.');
  });

  test('the parser reports where the problem is', () => {
    let caught = null;

    try {
      ValueParser.parseOne('[1,\n  2,\n  3');
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalSyntaxError);
    expect(caught.line).toBe(3);
    expect(caught.column).toBe(4);
    expect(caught.message).toBe('3:4: Expected `,` or `]`.');
  });

  test('a primitive payload error names the type and the problem', () => {
    expect(() => ValueParser.parseOne('(= regExp: { source: "a", flags: "" } =)'))
      .toThrow('Bad payload for `regExp`: missing property `flavor`.');
    expect(() => ValueParser.parseOne('(= epochNsec: 1.5 =)'))
      .toThrow('Bad payload for `epochNsec`: expected a value of type `integer`; got `float`.');
  });
});
