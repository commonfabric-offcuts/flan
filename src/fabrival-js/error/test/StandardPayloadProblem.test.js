import {
  FabrivalRuntimeError, FabrivalSyntaxError, StandardPayloadProblem
} from '@this/error';

describe('StandardPayloadProblem', () => {
  test('is reported in the same words as a syntax error and as runtime errors', () => {
    const problem = StandardPayloadProblem.unavailableUnknownReason('Unavailable@1', 'x');
    const detail  = 'Unknown unavailable reason: `x`.';

    expect(Object.isFrozen(problem)).toBe(true);
    expect(problem.tag).toBe('Unavailable@1');
    expect(problem.key).toBeNull();
    expect(problem.detail).toBe(detail);
    const location = { line: 1, column: 18 };

    expect(FabrivalSyntaxError.fvj1StateProblem(problem, location).message)
      .toBe(`1:18: Bad state for \`Unavailable@1\`: ${detail}`);
    expect(FabrivalRuntimeError.fvj1BadPayload(problem).message)
      .toBe(`Cannot write an instance tagged \`Unavailable@1\` as FVJ1: ${detail}`);
    expect(FabrivalRuntimeError.hashBadPayload(problem, 'fid1').message)
      .toBe(`Cannot hash an instance tagged \`Unavailable@1\` with \`fid1\`: ${detail}`);
  });

  test.each`
    problem                                                                                  | detail
    ${StandardPayloadProblem.emptyProperty('KeyPair@1', 'algorithm')}                       | ${'`algorithm` must be non-empty.'}
    ${StandardPayloadProblem.extraProperty('KeyPair@1', 'x')}                               | ${'unexpected property `x`.'}
    ${StandardPayloadProblem.missingProperty('KeyPair@1', 'publicKey')}                     | ${'missing property `publicKey`.'}
    ${StandardPayloadProblem.propertyWrongType('KeyPair@1', 'algorithm', 'string', 'null')} | ${'`algorithm` must be a value of type `string`; got `null`.'}
    ${StandardPayloadProblem.unavailableErrorNeedsKind('Unavailable@1')}                    | ${'Unavailable reason `error` requires an error kind.'}
    ${StandardPayloadProblem.unavailableReasonTakesNoKind('Unavailable@1', 'pending')}      | ${'Unavailable reason `pending` does not take an error kind.'}
    ${StandardPayloadProblem.unavailableReasonTakesNoMessage('Unavailable@1', 'pending')}   | ${'Unavailable reason `pending` does not take a message.'}
    ${StandardPayloadProblem.unavailableUnknownErrorKind('Unavailable@1', 'x')}             | ${'Unknown unavailable error kind: `x`.'}
    ${StandardPayloadProblem.unavailableUnknownReason('Unavailable@1', 'x')}                | ${'Unknown unavailable reason: `x`.'}
    ${StandardPayloadProblem.wrongType('EpochDay@1', 'int', 'string')}                      | ${'expected a value of type `int`; got `string`.'}
  `('has the detail $detail', ({ problem, detail }) => {
    expect(problem.detail).toBe(detail);
  });

  test('names the property at fault, where the problem is with one', () => {
    expect(StandardPayloadProblem.emptyProperty('KeyPair@1', 'algorithm').key)
      .toBe('algorithm');
    expect(StandardPayloadProblem.extraProperty('KeyPair@1', 'x').key)
      .toBe('x');
    expect(StandardPayloadProblem.propertyWrongType('KeyPair@1', 'publicKey', 'blob', 'string').key)
      .toBe('publicKey');
    expect(StandardPayloadProblem.missingProperty('KeyPair@1', 'publicKey').key)
      .toBeNull();
    expect(StandardPayloadProblem.wrongType('EpochDay@1', 'int', 'string').key)
      .toBeNull();
  });
});
