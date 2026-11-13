import { Fval1Parser } from '@this/codec-fval1';
import { FabricInteger } from '@this/data-model';
import { FabrivalArgumentError, FabrivalError, FabrivalInternalError, FabrivalRuntimeError, FabrivalSyntaxError, PrimitivePayloadProblem } from '@this/error';
import { Environment, Expression } from '@this/expression';
import { Base64Url } from '@this/util';

describe('error class names', () => {
  test('are stable literals, not derived from the class bindings', () => {
    expect(FabrivalError.NAME).toBe('FabrivalError');
    expect(FabrivalArgumentError.NAME).toBe('FabrivalArgumentError');
    expect(FabrivalInternalError.NAME).toBe('FabrivalInternalError');
    expect(FabrivalRuntimeError.NAME).toBe('FabrivalRuntimeError');
    expect(FabrivalSyntaxError.NAME).toBe('FabrivalSyntaxError');
    expect(FabrivalArgumentError.mustBe('x', 'string').name).toBe('FabrivalArgumentError');
    expect(FabrivalInternalError.abstractMethod('x').name).toBe('FabrivalInternalError');
    expect(new FabrivalError('x').name).toBe('FabrivalError');
    expect(FabrivalRuntimeError.unsupportedGetter('x', 'null').name).toBe('FabrivalRuntimeError');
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

  test('`inPart()` prefixes the part and keeps the cause', () => {
    const cause = FabrivalRuntimeError.holeCountNotPositive();
    const error = FabrivalRuntimeError.inPart('hole count', '(0)', cause);

    expect(error.message).toBe('In hole count `(0)`: Hole count must be a positive integer.');
    expect(error.cause).toBe(cause);
  });

  test('`partWrongType()` names the part, capitalized', () => {
    expect(FabrivalRuntimeError.partWrongType('record key', 'string', 'integer').message)
      .toBe('Record key must be a value of type `string`; got `integer`.');
  });

  test('the runtime wraps the underlying error', () => {
    let caught = null;

    try {
      Expression.parse('value[1]')
        .evaluate(Environment.EMPTY.with('value', new FabricInteger(1n)));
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

    expect(() => Fval1Parser.parseOne('[1', 'in.txt')).toThrow('in.txt:1:3: Expected `,` or `]`.');
    expect(() => Fval1Parser.parseOne('[1')).toThrow('1:3: Expected `,` or `]`.');
  });

  test('factories carry the location and prefix the message with it', () => {
    const error = FabrivalSyntaxError.expected('`]`', { line: 3, column: 7 });

    expect(error).toBeInstanceOf(FabrivalSyntaxError);
    expect(error.line).toBe(3);
    expect(error.column).toBe(7);
    expect(error.message).toBe('3:7: Expected `]`.');
  });

  test('`unexpectedToken()` names the token and what was expected', () => {
    const error = FabrivalSyntaxError.unexpectedToken(']', '`:`', { line: 1, column: 8 });

    expect(error.message).toBe('1:8: Unexpected token `]`; expected `:`.');
    expect(() => Fval1Parser.parseOne('#Abc@1(1]')).toThrow('1:9: Unexpected token `]`; expected `)`.');
    expect(() => Fval1Parser.parseOne('[1,]')).toThrow('1:4: Unexpected token `]`; expected a value.');
    expect(() => Fval1Parser.parseOne('{a}')).toThrow('1:3: Unexpected token `}`; expected `:`.');
    expect(() => Fval1Parser.parseOne('{a')).toThrow('1:3: Expected `:`.');
    expect(() => Fval1Parser.parseOne('1 2')).toThrow('1:3: Unexpected token `2`; expected end of input after the value.');
  });

  test('the parser reports where the problem is', () => {
    let caught = null;

    try {
      Fval1Parser.parseOne('[1,\n  2,\n  3');
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalSyntaxError);
    expect(caught.line).toBe(3);
    expect(caught.column).toBe(4);
    expect(caught.message).toBe('3:4: Expected `,` or `]`.');
  });

  test('a primitive payload error names the type and the problem', () => {
    expect(() => Fval1Parser.parseOne('##regExp { source: "a", flags: "" }'))
      .toThrow('Bad payload for `regExp`: missing property `flavor`.');
    expect(() => Fval1Parser.parseOne('##epochNsec(1.5)'))
      .toThrow('Bad payload for `epochNsec`: expected a value of type `integer`; got `float`.');
  });
});

describe('FabrivalArgumentError', () => {
  test('factories make instances of the class', () => {
    expect(FabrivalArgumentError.mustBe('value', 'bigint').message).toBe('`value` must be of type `bigint`.');
    expect(FabrivalArgumentError.mustBeOneOf('value', ['string', 'FabricString']).message)
      .toBe('`value` must be of type `string` or `FabricString`.');
    expect(FabrivalArgumentError.mustBeOneOf('x', ['a', 'b', 'c']).message).toBe('`x` must be of type `a`, `b`, or `c`.');
    expect(FabrivalArgumentError.limitedInstances('FabricNull', 'FabricNull.INSTANCE', 1).message)
      .toBe('Use `FabricNull.INSTANCE`; `FabricNull` has exactly one instance.');
    expect(FabrivalArgumentError.limitedInstances('FabricBoolean', 'FabricBoolean.from()', 2).message)
      .toBe('Use `FabricBoolean.from()`; `FabricBoolean` has exactly two instances.');
    expect(FabrivalArgumentError.notFabricValue(5n))
      .toBeInstanceOf(FabrivalError);
    expect(FabrivalArgumentError.notInitialized('Sha256').message)
      .toBe('`Sha256` is not initialized; await `Fabrival.init()` first.');
  });

  test('describes odd values without throwing', () => {
    expect(() => FabrivalArgumentError.notFabricValue(Object.create(null)))
      .not.toThrow();
    expect(FabrivalArgumentError.notFabricValue(null).message).toBe('Expected a `FabricValue`; got `null`.');
    expect(FabrivalArgumentError.notFabricValue(5n).message).toBe('Expected a `FabricValue`; got `5n`.');
    expect(FabrivalArgumentError.notFabricValue(new Map()).message).toBe('Expected a `FabricValue`; got `Map`.');
  });

  test('`Base64Url.decode()` reports problems with it', () => {
    expect(() => Base64Url.decode('A')).toThrow(FabrivalArgumentError);
    expect(() => Base64Url.decode('A+')).toThrow('Invalid base64url character: `+`.');
    expect(() => Base64Url.decode('AB')).toThrow('Non-canonical base64url: leftover bits are not zero.');
    expect(Base64Url.problemOf('AA')).toBeNull();
    expect(Base64Url.problemOf('A')?.kind).toBe('badLength');
    expect(Base64Url.problemOf('A+')?.kind).toBe('badCharacter');
    expect(Base64Url.problemOf('A+')?.char).toBe('+');
    expect(Base64Url.problemOf('AB')?.kind).toBe('nonCanonical');
  });

  test('the parser turns payload problems into syntax errors, not argument errors', () => {
    expect(() => Fval1Parser.parseOne('#0b64 [x: AB]')).toThrow(FabrivalSyntaxError);
    expect(() => Fval1Parser.parseOne('#0b64 [x: AB]'))
      .toThrow('1:11: Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.');
    expect(() => Fval1Parser.parseOne('##unavailable { reason: "bogus" }')).toThrow(FabrivalSyntaxError);
    expect(() => Fval1Parser.parseOne('##unavailable { reason: "bogus" }'))
      .toThrow('Bad payload for `unavailable`: Unknown unavailable reason: `bogus`.');
  });
});

describe('PrimitivePayloadProblem', () => {
  test('is reported in the same words as a syntax error and as a runtime error', () => {
    const problem = PrimitivePayloadProblem.wrongType('epochDay', 'integer', 'string');
    const message = 'Bad payload for `epochDay`: expected a value of type `integer`; got `string`.';

    expect(Object.isFrozen(problem)).toBe(true);
    expect(problem.typeName).toBe('epochDay');
    expect(problem.message).toBe(message);
    const location = { line: 1, column: 12 };

    expect(FabrivalSyntaxError.badPrimitivePayload(problem, location).message)
      .toBe(`1:12: ${message}`);
    expect(FabrivalRuntimeError.badPrimitivePayload(problem).message)
      .toBe(message);
  });

  test.each`
    problem                                                                   | message
    ${PrimitivePayloadProblem.emptyProperty('keyPair', 'algorithm')}          | ${'Bad payload for `keyPair`: `algorithm` must be non-empty.'}
    ${PrimitivePayloadProblem.extraProperty('regExp', 'x')}                   | ${'Bad payload for `regExp`: unexpected property `x`.'}
    ${PrimitivePayloadProblem.missingProperty('regExp', 'flags')}             | ${'Bad payload for `regExp`: missing property `flags`.'}
    ${PrimitivePayloadProblem.propertyWrongType('regExp', 'flags', 'string', 'null')} | ${'Bad payload for `regExp`: `flags` must be a value of type `string`; got `null`.'}
    ${PrimitivePayloadProblem.unavailableErrorNeedsKind()}                    | ${'Bad payload for `unavailable`: Unavailable reason `error` requires an error kind.'}
    ${PrimitivePayloadProblem.unavailableReasonTakesNoKind('pending')}        | ${'Bad payload for `unavailable`: Unavailable reason `pending` does not take an error kind.'}
    ${PrimitivePayloadProblem.unavailableReasonTakesNoMessage('pending')}     | ${'Bad payload for `unavailable`: Unavailable reason `pending` does not take an error message.'}
    ${PrimitivePayloadProblem.unavailableUnknownErrorKind('x')}               | ${'Bad payload for `unavailable`: Unknown unavailable error kind: `x`.'}
    ${PrimitivePayloadProblem.unavailableUnknownReason('x')}                  | ${'Bad payload for `unavailable`: Unknown unavailable reason: `x`.'}
  `('has the message $message', ({ problem, message }) => {
    expect(problem.message).toBe(message);
  });
});

describe('FabrivalInternalError', () => {
  test('factories make instances of the class', () => {
    const error = FabrivalInternalError.duplicateTypeName('integer');

    expect(error).toBeInstanceOf(FabrivalInternalError);
    expect(error).toBeInstanceOf(FabrivalError);
    expect(error.message).toBe('Duplicate registration of type `integer`.');
    expect(FabrivalInternalError.abstractMethod('_impl_equals').message)
      .toBe('Abstract method `_impl_equals` was not overridden.');
  });
});
