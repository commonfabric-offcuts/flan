import {
  BaseFabricValue, FabricClass, FabricFloat, FabricInt, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';

describe('FabricInt', () => {
  const tooLarge = () => new FlanSyntaxError('Too large.', {
    line: null, column: null
  });

  describe('.MAX_BITS', () => {
    test('is 2^19, half the least major engine\'s bound on a `bigint`', () => {
      expect(FabricInt.MAX_BITS).toBe(2 ** 19);
    });

    test('is lowered while a `_testing_withMaxBits()` function runs, and restored after', () => {
      const result =
        FabricInt._testing_withMaxBits(8, () => FabricInt.MAX_BITS);

      expect(result).toBe(8);
      expect(FabricInt.MAX_BITS).toBe(2 ** 19);
    });

    test('is restored when a `_testing_withMaxBits()` function throws', () => {
      expect(() => FabricInt._testing_withMaxBits(8, () => {
        throw new Error('boom');
      })).toThrow('boom');
      expect(FabricInt.MAX_BITS).toBe(2 ** 19);
    });
  });

  describe('the model method `op +`', () => {
    test.each`
    value
    ${0n}
    ${5n}
    ${-5n}
    ${1n << 64n}
    `('is the value itself: $value', ({ value }) => {
      const int = new FabricInt(value);

      expect(int['_model_op +']()).toBe(int);
    });

    test('takes one optional argument', () => {
      const method = FabricInt.prototype['_model_op +'];

      expect(method.length).toBe(0);
      expect(BaseFabricValue.optArgsOf(method)).toBe(1);
    });
  });

  describe('the model method `op -`', () => {
    test.each`
    value            | expected
    ${0n}            | ${0n}
    ${5n}            | ${-5n}
    ${-5n}           | ${5n}
    ${1n << 64n}     | ${-(1n << 64n)}
    ${-(1n << 64n)}  | ${1n << 64n}
    `('is the negation: $value', ({ value, expected }) => {
      const result = new FabricInt(value)['_model_op -']();

      expect(result).toBeInstanceOf(FabricInt);
      expect(result.value).toBe(expected);
    });

    test('takes one optional argument', () => {
      const method = FabricInt.prototype['_model_op -'];

      expect(method.length).toBe(0);
      expect(BaseFabricValue.optArgsOf(method)).toBe(1);
    });
  });

  describe('the arithmetic model methods, with an argument', () => {
    const big = 1n << 64n;

    test.each`
    method    | a      | b       | expected
    ${'op +'} | ${2n}  | ${3n}   | ${5n}
    ${'op +'} | ${-2n} | ${big}  | ${big - 2n}
    ${'op -'} | ${2n}  | ${3n}   | ${-1n}
    ${'op -'} | ${big} | ${-big} | ${2n * big}
    ${'op *'} | ${6n}  | ${-7n}  | ${-42n}
    ${'op *'} | ${big} | ${big}  | ${big * big}
    ${'op *'} | ${0n}  | ${big}  | ${0n}
    ${'op /'} | ${7n}  | ${2n}   | ${3n}
    ${'op /'} | ${-7n} | ${2n}   | ${-3n}
    ${'op /'} | ${7n}  | ${-2n}  | ${-3n}
    ${'op /'} | ${-7n} | ${-2n}  | ${3n}
    ${'op /'} | ${0n}  | ${5n}   | ${0n}
    ${'op %'} | ${7n}  | ${2n}   | ${1n}
    ${'op %'} | ${-7n} | ${2n}   | ${-1n}
    ${'op %'} | ${7n}  | ${-2n}  | ${1n}
    ${'op %'} | ${-7n} | ${-2n}  | ${-1n}
    ${'op %'} | ${6n}  | ${3n}   | ${0n}
    ${'op %'} | ${big + 5n} | ${big} | ${5n}
    ${'op **'} | ${2n}  | ${10n}  | ${1024n}
    ${'op **'} | ${-2n} | ${3n}   | ${-8n}
    ${'op **'} | ${-2n} | ${4n}   | ${16n}
    ${'op **'} | ${0n}  | ${0n}   | ${1n}
    ${'op **'} | ${0n}  | ${7n}   | ${0n}
    ${'op **'} | ${big} | ${0n}   | ${1n}
    ${'op **'} | ${big} | ${2n}   | ${big * big}
    ${'op **'} | ${1n}  | ${big}  | ${1n}
    ${'op **'} | ${-1n} | ${big}  | ${1n}
    ${'op **'} | ${-1n} | ${big + 1n} | ${-1n}
    `('`$method` of $a and $b is $expected', ({ method, a, b, expected }) => {
      const result = new FabricInt(a)[`_model_${method}`](new FabricInt(b));

      expect(result).toBeInstanceOf(FabricInt);
      expect(result.value).toBe(expected);
    });

    test('`op **` with a negative exponent is a runtime error', () => {
      expect(() => new FabricInt(2n)['_model_op **'](new FabricInt(-1n)))
        .toThrow(new FlanRuntimeError(
          'Exponent must not be negative; got `-1`.'));
    });

    test('`op **` of `0` or `1` returns the value itself', () => {
      for (const v of [0n, 1n]) {
        const int = new FabricInt(v);

        expect(int['_model_op **'](new FabricInt(5n))).toBe(int);
      }
    });

    test('`op /` by zero is a runtime error', () => {
      expect(() => new FabricInt(1n)['_model_op /'](new FabricInt(0n)))
        .toThrow(new FlanRuntimeError('Division by zero.'));
    });

    test('`op %` by zero is a runtime error', () => {
      expect(() => new FabricInt(1n)['_model_op %'](new FabricInt(0n)))
        .toThrow(new FlanRuntimeError('Division by zero.'));
    });

    test.each`
    method    | verb
    ${'op +'} | ${'add'}
    ${'op -'} | ${'subtract'}
    ${'op *'} | ${'multiply'}
    ${'op /'} | ${'divide'}
    ${'op %'} | ${'take the remainder of'}
    ${'op **'} | ${'exponentiate'}
    `('`$method` of a value of another type is a runtime error', ({ method, verb }) => {
      const int = new FabricInt(1n);

      expect(() => int[`_model_${method}`](new FabricFloat(1.5))).toThrow(
        `Cannot ${verb} a value of class \`Int\` and one of class \`Float\`.`);
      expect(() => int[`_model_${method}`](new FabricString('1'))).toThrow(
        `Cannot ${verb} a value of class \`Int\` and one of class \`String\`.`);
    });

    test('a result past `MAX_BITS` is a runtime error', () => {
      FabricInt._testing_withMaxBits(8, () => {
        const message = '`int` too large: more than 8 bits.';
        const max     = new FabricInt(255n);

        expect(max['_model_op +'](new FabricInt(0n)).value).toBe(255n);
        expect(() => max['_model_op +'](new FabricInt(1n))).toThrow(message);
        expect(() => new FabricInt(-255n)['_model_op -'](new FabricInt(1n)))
          .toThrow(message);
        expect(new FabricInt(15n)['_model_op *'](new FabricInt(17n)).value)
          .toBe(255n);
        expect(() => new FabricInt(16n)['_model_op *'](new FabricInt(16n)))
          .toThrow(message);
        expect(() => max['_model_op *'](max)).toThrow(FlanRuntimeError);
        expect(new FabricInt(2n)['_model_op **'](new FabricInt(7n)).value)
          .toBe(128n);
        expect(() => new FabricInt(2n)['_model_op **'](new FabricInt(8n)))
          .toThrow(message);
        expect(new FabricInt(-3n)['_model_op **'](new FabricInt(5n)).value)
          .toBe(-243n);
        expect(() => new FabricInt(3n)['_model_op **'](new FabricInt(6n)))
          .toThrow(message);
      });
    });

    test('`op **` throws for a power past `MAX_BITS`, without computing it', () => {
      const huge = new FabricInt(1n << 100n);

      expect(() => new FabricInt(2n)['_model_op **'](huge))
        .toThrow(FlanRuntimeError);
      expect(() => new FabricInt(3n)['_model_op **'](new FabricInt(400000000n)))
        .toThrow(FlanRuntimeError);
    });
  });

  describe('the bitwise model methods', () => {
    const big = 1n << 64n;

    test.each`
    method    | a       | b        | expected
    ${'op &'} | ${12n}  | ${10n}   | ${8n}
    ${'op &'} | ${-1n}  | ${big}   | ${big}
    ${'op &'} | ${-8n}  | ${7n}    | ${0n}
    ${'op |'} | ${12n}  | ${10n}   | ${14n}
    ${'op |'} | ${-8n}  | ${3n}    | ${-5n}
    ${'op ^'} | ${12n}  | ${10n}   | ${6n}
    ${'op ^'} | ${-1n}  | ${5n}    | ${-6n}
    ${'op <<'} | ${1n}  | ${4n}    | ${16n}
    ${'op <<'} | ${-3n} | ${2n}    | ${-12n}
    ${'op <<'} | ${16n} | ${-2n}   | ${4n}
    ${'op <<'} | ${1n}  | ${-1n}   | ${0n}
    ${'op <<'} | ${0n}  | ${big}   | ${0n}
    ${'op <<'} | ${5n}  | ${0n}    | ${5n}
    ${'op >>'} | ${16n} | ${2n}    | ${4n}
    ${'op >>'} | ${-5n} | ${1n}    | ${-3n}
    ${'op >>'} | ${-1n} | ${big}   | ${-1n}
    ${'op >>'} | ${7n}  | ${big}   | ${0n}
    ${'op >>'} | ${3n}  | ${-2n}   | ${12n}
    `('`$method` of $a and $b is $expected', ({ method, a, b, expected }) => {
      const result = new FabricInt(a)[`_model_${method}`](new FabricInt(b));

      expect(result).toBeInstanceOf(FabricInt);
      expect(result.value).toBe(expected);
    });

    test.each`
    method     | verb
    ${'op &'}  | ${'bitwise-and'}
    ${'op |'}  | ${'bitwise-or'}
    ${'op ^'}  | ${'bitwise-xor'}
    ${'op <<'} | ${'shift'}
    ${'op >>'} | ${'shift'}
    `('`$method` of a value of another type is a runtime error', ({ method, verb }) => {
      expect(() => new FabricInt(1n)[`_model_${method}`](new FabricFloat(1.5)))
        .toThrow(
          `Cannot ${verb} a value of class \`Int\` and one of class`
            + ' `Float`.');
    });

    test('a shift past `MAX_BITS` throws, without computing it', () => {
      const huge = new FabricInt(1n << 100n);

      expect(() => new FabricInt(1n)['_model_op <<'](huge))
        .toThrow(FlanRuntimeError);
      expect(() => new FabricInt(1n)['_model_op >>'](new FabricInt(-(1n << 100n))))
        .toThrow(FlanRuntimeError);

      FabricInt._testing_withMaxBits(8, () => {
        const message = '`int` too large: more than 8 bits.';

        expect(new FabricInt(1n)['_model_op <<'](new FabricInt(7n)).value)
          .toBe(128n);
        expect(() => new FabricInt(1n)['_model_op <<'](new FabricInt(8n)))
          .toThrow(message);
        expect(() => new FabricInt(255n)['_model_op ^'](new FabricInt(-1n)))
          .toThrow(message);
      });
    });
  });

  describe('the model method `op ~`', () => {
    test.each`
    value                | expected
    ${0n}                | ${-1n}
    ${-1n}               | ${0n}
    ${5n}                | ${-6n}
    ${-6n}               | ${5n}
    ${1n << 64n}         | ${-(1n << 64n) - 1n}
    ${-(1n << 64n) - 1n} | ${1n << 64n}
    `('is the ones\' complement, `-n - 1`: $value', ({ value, expected }) => {
      const result = new FabricInt(value)['_model_op ~']();

      expect(result).toBeInstanceOf(FabricInt);
      expect(result.value).toBe(expected);
    });

    test('takes no arguments', () => {
      expect(FabricInt.prototype['_model_op ~'].length).toBe(0);
    });
  });

  describe('.SURE_BITS', () => {
    test('is a length every engine holds', () => {
      expect(FabricInt.SURE_BITS).toBe(2 ** 16);
    });

    test('is no more than the limit', () => {
      FabricInt._testing_withMaxBits(8, () => {
        expect(FabricInt.SURE_BITS).toBe(8);
      });
    });
  });

  describe('.convertWithin()', () => {
    test('returns what the conversion makes', () => {
      expect(FabricInt.convertWithin(() => 255n, 8, 8, tooLarge))
        .toBe(255n);
    });

    test('throws without converting when the least length is past the limit', () => {
      let   converted = false;
      const convert   = () => {
        converted = true;
        return 0n;
      };

      FabricInt._testing_withMaxBits(8, () => {
        expect(() => FabricInt.convertWithin(convert, 9, 12, tooLarge))
          .toThrow('Too large.');
      });
      expect(converted).toBe(false);
    });

    test.each`
    value            | refused
    ${0n}            | ${false}
    ${255n}          | ${false}
    ${-255n}         | ${false}
    ${256n}          | ${true}
    ${-256n}         | ${true}
    ${1n << 100n}    | ${true}
    ${-(1n << 100n)} | ${true}
    `('checks a result against the limit when the greatest length is past it: $value', ({ value, refused }) => {
      const convert =
        () => FabricInt.convertWithin(() => value, 0, 128, tooLarge);

      FabricInt._testing_withMaxBits(8, () => {
        if (refused) {
          expect(convert).toThrow('Too large.');
        } else {
          expect(convert()).toBe(value);
        }
      });
    });
  });

  describe('the model method `op as`', () => {
    const FLOAT = FabricClass.typeClassForNameElseNull('Float');

    test.each`
    value             | expected
    ${0n}             | ${0}
    ${-7n}            | ${-7}
    ${2n ** 53n}      | ${2 ** 53}
    ${-(2n ** 53n)}   | ${-(2 ** 53)}
    ${2n ** 1000n}    | ${2 ** 1000}
    `('converts `$value` to a `float` exactly', ({ value, expected }) => {
      const result = /** @type {*} */ (new FabricInt(value))['_model_op as'](FLOAT);

      expect(result).toBeInstanceOf(FabricFloat);
      expect(result.value).toBe(expected);
    });

    test.each`
    value                | what
    ${(2n ** 53n) + 1n}  | ${'`9007199254740993`'}
    ${-(2n ** 53n) - 1n} | ${'`-9007199254740993`'}
    ${2n ** 1024n}       | ${'it'}
    `('throws for `$value`, which a `float` does not hold exactly', ({ value, what }) => {
      expect(() => /** @type {*} */ (new FabricInt(value))['_model_op as'](FLOAT))
        .toThrow('Cannot convert a value of class `Int` to class `Float`: '
          + `${what} is too large to be exact.`);
    });

    test('gives no answer (`null`) for any other class', () => {
      const int = /** @type {*} */ (new FabricInt(1n));

      expect(int['_model_op as'](FabricClass.typeClassForNameElseNull('Int'))).toBe(null);
      expect(int['_model_op as'](FabricClass.typeClassForNameElseNull('String'))).toBe(null);
      expect(int['_model_op as'](new FabricSymbol('float'))).toBe(null);
      expect(int['_model_op as'](new FabricFloat(1))).toBe(null);
    });
  });
});
