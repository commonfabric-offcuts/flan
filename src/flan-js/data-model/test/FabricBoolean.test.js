import { FabricBoolean, FabricInt } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

describe('FabricBoolean', () => {
  describe('the model method `op !`', () => {
    test('is the logical "not"', () => {
      expect(FabricBoolean.TRUE['_model_op !']()).toBe(FabricBoolean.FALSE);
      expect(FabricBoolean.FALSE['_model_op !']()).toBe(FabricBoolean.TRUE);
    });

    test('takes no arguments', () => {
      expect(FabricBoolean.prototype['_model_op !'].length).toBe(0);
    });
  });
});

describe('FabricBoolean.valueOfFunctionResult()', () => {
  test.each`
    result                 | expected
    ${FabricBoolean.TRUE}  | ${true}
    ${FabricBoolean.FALSE} | ${false}
  `('gets the value of $expected', ({ result, expected }) => {
    expect(FabricBoolean.valueOfFunctionResult('filter', result))
      .toBe(expected);
  });

  test.each`
    result                  | got
    ${null}                 | ${'`void`'}
    ${FabricInt.from(0)}    | ${'a value of class `Int`'}
  `('throws for a result of $got', ({ result, got }) => {
    expect(() => FabricBoolean.valueOfFunctionResult('filter', result))
      .toThrow(new FlanRuntimeError('The result of the function given'
        + ` to \`.filter()\` must be a \`Boolean\`; got ${got}.`));
  });
});
