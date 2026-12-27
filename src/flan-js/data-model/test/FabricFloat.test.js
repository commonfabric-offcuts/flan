import {
  FabricClass, FabricFloat, FabricInt, FabricSymbol
} from '@this/data-model';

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

    test('has no required argument', () => {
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

    test('has no required argument', () => {
      expect(FabricFloat.prototype['_model_op -'].length).toBe(0);
    });
  });

  describe('the arithmetic model methods', () => {
    test.each`
    method     | a           | b           | expected
    ${'op +'}  | ${1.5}      | ${2.25}     | ${3.75}
    ${'op -'}  | ${1}        | ${3}        | ${-2}
    ${'op *'}  | ${2}        | ${0.5}      | ${1}
    ${'op /'}  | ${7}        | ${2}        | ${3.5}
    ${'op /'}  | ${1}        | ${0}        | ${Infinity}
    ${'op /'}  | ${-1}       | ${0}        | ${-Infinity}
    ${'op /'}  | ${0}        | ${0}        | ${NaN}
    ${'op %'}  | ${5.5}      | ${2}        | ${1.5}
    ${'op %'}  | ${-5.5}     | ${2}        | ${-1.5}
    ${'op %'}  | ${5.5}      | ${-2}       | ${1.5}
    ${'op %'}  | ${1}        | ${0}        | ${NaN}
    ${'op %'}  | ${Infinity} | ${2}        | ${NaN}
    ${'op %'}  | ${3}        | ${Infinity} | ${3}
    ${'op %'}  | ${-0}       | ${1}        | ${-0}
    ${'op *'}  | ${-0}       | ${1}        | ${-0}
    ${'op +'}  | ${-0}       | ${-0}       | ${-0}
    ${'op *'}  | ${1e308}    | ${10}       | ${Infinity}
    ${'op **'} | ${2}        | ${-1}       | ${0.5}
    ${'op **'} | ${-8}       | ${1 / 3}    | ${NaN}
    ${'op **'} | ${NaN}      | ${0}        | ${1}
    ${'op **'} | ${1}        | ${NaN}      | ${NaN}
    ${'op **'} | ${-1}       | ${Infinity} | ${NaN}
    ${'op **'} | ${-0}       | ${-1}       | ${-Infinity}
    ${'op **'} | ${15}       | ${-0.5}     | ${0.25819888974716115}
    ${'op **'} | ${9}        | ${17}       | ${16677181699666568}
    `('$a $method $b is $expected', ({ method, a, b, expected }) => {
      const result =
        new FabricFloat(a)[`_model_${method}`](new FabricFloat(b));

      expect(result).toBeInstanceOf(FabricFloat);
      expect(Object.is(result.value, expected)).toBe(true);
    });

    test.each`
    method     | verb
    ${'op +'}  | ${'add'}
    ${'op -'}  | ${'subtract'}
    ${'op *'}  | ${'multiply'}
    ${'op /'}  | ${'divide'}
    ${'op %'}  | ${'take the remainder of'}
    ${'op **'} | ${'exponentiate'}
    `('throws for another type: $method', ({ method, verb }) => {
      const call = () =>
        new FabricFloat(1)[`_model_${method}`](new FabricInt(1n));

      expect(call).toThrow(
        `Cannot ${verb} a value of class \`Float\` and one of class \`Int\`.`);
    });
  });

  describe('the rounding model methods', () => {
    test.each`
    value        | floor        | ceil         | round        | trunc
    ${2.5}       | ${2}         | ${3}         | ${3}         | ${2}
    ${-2.5}      | ${-3}        | ${-2}        | ${-2}        | ${-2}
    ${2.4}       | ${2}         | ${3}         | ${2}         | ${2}
    ${-2.6}      | ${-3}        | ${-2}        | ${-3}        | ${-2}
    ${-0.5}      | ${-1}        | ${-0}        | ${-0}        | ${-0}
    ${-0.4}      | ${-1}        | ${-0}        | ${-0}        | ${-0}
    ${-0}        | ${-0}        | ${-0}        | ${-0}        | ${-0}
    ${Infinity}  | ${Infinity}  | ${Infinity}  | ${Infinity}  | ${Infinity}
    ${-Infinity} | ${-Infinity} | ${-Infinity} | ${-Infinity} | ${-Infinity}
    ${NaN}       | ${NaN}       | ${NaN}       | ${NaN}       | ${NaN}
    `('rounds $value', ({ value, floor, ceil, round, trunc }) => {
      const float = new FabricFloat(value);

      const cases =
        [['floor', floor], ['ceil', ceil], ['round', round], ['trunc', trunc]];

      for (const [name, expected] of cases) {
        const result = float[`_model_${name}`]();

        expect(result).toBeInstanceOf(FabricFloat);
        expect(Object.is(result.value, expected)).toBe(true);
      }
    });

    test('gives back the same value when nothing changes', () => {
      const float = new FabricFloat(3);

      expect(float['_model_round']()).toBe(float);
      expect(float['_model_floor']()).toBe(float);
    });
  });

  describe('the model method `op as`', () => {
    const INT = FabricClass.typeClassForNameElseNull('Int');

    test.each`
    value     | expected
    ${3}      | ${3n}
    ${-0}     | ${0n}
    ${2 ** 60} | ${2n ** 60n}
    `('converts `$value` to an `int` exactly', ({ value, expected }) => {
      const result = /** @type {*} */ (new FabricFloat(value))['_model_op as'](INT);

      expect(result).toBeInstanceOf(FabricInt);
      expect(result.value).toBe(expected);
    });

    test.each`
    value        | why
    ${0.5}       | ${'`0.5` is not integral'}
    ${-1.5e-9}   | ${'`-1.5e-9` is not integral'}
    ${NaN}       | ${'`nan` is not finite'}
    ${Infinity}  | ${'`infinity` is not finite'}
    ${-Infinity} | ${'`-infinity` is not finite'}
    `('throws for `$value`', ({ value, why }) => {
      expect(() => /** @type {*} */ (new FabricFloat(value))['_model_op as'](INT))
        .toThrow(`Cannot convert a value of class \`Float\` to class \`Int\`: ${why}.`);
    });

    test('gives no answer (`null`) for any other class', () => {
      const float = /** @type {*} */ (new FabricFloat(1));

      expect(float['_model_op as'](FabricClass.typeClassForNameElseNull('Float'))).toBe(null);
      expect(float['_model_op as'](FabricClass.typeClassForNameElseNull('String'))).toBe(null);
      expect(float['_model_op as'](new FabricSymbol('int'))).toBe(null);
      expect(float['_model_op as'](new FabricInt(1n))).toBe(null);
    });
  });
});
