import { FabricInteger } from '#x/data-model';
import { FabrivalAccessError, FabrivalError, FabrivalSyntaxError } from '#x/error';
import { Expression } from '#x/expression';
import { ValueParser } from '#x/parser';


describe('FabrivalAccessError', () => {
  test('factories make instances of the class', () => {
    const error = FabrivalAccessError.indexOutOfRange(5n, 2);

    expect(error).toBeInstanceOf(FabrivalAccessError);
    expect(error).toBeInstanceOf(FabrivalError);
    expect(error.message).toBe('Index 5 out of range (length 2).');
  });

  test('`inStep()` prefixes the step and keeps the cause', () => {
    const cause = FabrivalAccessError.unsupportedGetter('length', 'integer');
    const error = FabrivalAccessError.inStep('.length', cause);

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

    expect(caught).toBeInstanceOf(FabrivalAccessError);
    expect(caught.cause).toBeInstanceOf(FabrivalAccessError);
    expect(caught.cause.message).toBe('Cannot index a value of type `integer`.');
  });
});

describe('FabrivalSyntaxError', () => {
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
