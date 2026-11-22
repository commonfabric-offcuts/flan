import { FabricFloat } from '@this/data-model';

describe('FabricFloat', () => {
  describe('the model method `op +`', () => {
    test.each`
    value
    ${0}
    ${-0}
    ${1.5}
    ${-1.5}
    ${Infinity}
    ${-Infinity}
    ${NaN}
    `('is the value itself: $value', ({ value }) => {
      const float = new FabricFloat(value);

      expect(float['_model_op +']()).toBe(float);
    });

    test('takes no arguments', () => {
      expect(FabricFloat.prototype['_model_op +'].length).toBe(0);
    });
  });

  describe('the model method `op -`', () => {
    test.each`
    value                      | expected
    ${0}                       | ${-0}
    ${-0}                      | ${0}
    ${1.5}                     | ${-1.5}
    ${-1.5}                    | ${1.5}
    ${Number.MAX_VALUE}        | ${-Number.MAX_VALUE}
    ${Number.MIN_VALUE}        | ${-Number.MIN_VALUE}
    ${Infinity}                | ${-Infinity}
    ${-Infinity}               | ${Infinity}
    ${NaN}                     | ${NaN}
    `('is the IEEE 754 negation: $value', ({ value, expected }) => {
      const result = new FabricFloat(value)['_model_op -']();

      expect(result).toBeInstanceOf(FabricFloat);
      expect(Object.is(result.value, expected)).toBe(true);
    });

    test('takes no arguments', () => {
      expect(FabricFloat.prototype['_model_op -'].length).toBe(0);
    });
  });
});
