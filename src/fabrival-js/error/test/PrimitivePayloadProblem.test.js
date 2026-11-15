import {
  FabrivalRuntimeError, FabrivalSyntaxError, PrimitivePayloadProblem
} from '@this/error';

describe('PrimitivePayloadProblem', () => {
  test('is reported in the same words as a syntax error and as a runtime error', () => {
    const problem = PrimitivePayloadProblem.wrongType('epochDay', 'int', 'string');
    const message = 'Bad payload for `epochDay`: expected a value of type `int`; got `string`.';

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
    ${PrimitivePayloadProblem.extraProperty('keyPair', 'x')}                  | ${'Bad payload for `keyPair`: unexpected property `x`.'}
    ${PrimitivePayloadProblem.missingProperty('keyPair', 'publicKey')}        | ${'Bad payload for `keyPair`: missing property `publicKey`.'}
    ${PrimitivePayloadProblem.propertyWrongType('keyPair', 'algorithm', 'string', 'null')} | ${'Bad payload for `keyPair`: `algorithm` must be a value of type `string`; got `null`.'}
    ${PrimitivePayloadProblem.unavailableErrorNeedsKind()}                    | ${'Bad payload for `unavailable`: Unavailable reason `error` requires an error kind.'}
    ${PrimitivePayloadProblem.unavailableReasonTakesNoKind('pending')}        | ${'Bad payload for `unavailable`: Unavailable reason `pending` does not take an error kind.'}
    ${PrimitivePayloadProblem.unavailableReasonTakesNoMessage('pending')}     | ${'Bad payload for `unavailable`: Unavailable reason `pending` does not take an error message.'}
    ${PrimitivePayloadProblem.unavailableUnknownErrorKind('x')}               | ${'Bad payload for `unavailable`: Unknown unavailable error kind: `x`.'}
    ${PrimitivePayloadProblem.unavailableUnknownReason('x')}                  | ${'Bad payload for `unavailable`: Unknown unavailable reason: `x`.'}
  `('has the message $message', ({ problem, message }) => {
    expect(problem.message).toBe(message);
  });
});
