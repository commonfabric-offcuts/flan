import { FabricInt } from '@this/data-model';
import { FabrivalError, FabrivalRuntimeError } from '@this/error';
import { Environment, FlanRuntime } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text));

describe('FabrivalRuntimeError', () => {
  test('factories make instances of the class', () => {
    const error = FabrivalRuntimeError.indexOutOfRange(5n, 2);

    expect(error).toBeInstanceOf(FabrivalRuntimeError);
    expect(error).toBeInstanceOf(FabrivalError);
    expect(error.message).toBe('Index 5 out of range (length 2).');
  });

  test('`inAccess()` prefixes what was applied and keeps the cause', () => {
    const cause = FabrivalRuntimeError.unsupportedGetter('length', 'int');
    const error = FabrivalRuntimeError.inAccess('getter call', '.length', cause);

    expect(error.message).toBe('In getter call `.length`: Cannot get `.length` of a value of type `int`.');
    expect(error.cause).toBe(cause);
  });

  test('`inPart()` prefixes the part and keeps the cause', () => {
    const cause = FabrivalRuntimeError.holeCountNotPositive();
    const error = FabrivalRuntimeError.inPart('hole count', '(0)', cause);

    expect(error.message).toBe('In hole count `(0)`: Hole count must be a positive integer.');
    expect(error.cause).toBe(cause);
  });

  test('`partWrongType()` names the part, capitalized', () => {
    expect(FabrivalRuntimeError.partWrongType('record key', 'string', 'int').message)
      .toBe('Record key must be a value of type `string`; got `int`.');
  });

  test('the runtime wraps the underlying error', () => {
    let caught = null;

    try {
      prepare('value[1]')
        .evaluate(Environment.EMPTY.with('value', new FabricInt(1n)));
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.cause).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.cause.message).toBe('Cannot index a value of type `int`.');
  });
});
