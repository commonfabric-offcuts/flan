import { FabricInt } from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';

describe('FabricInt', () => {
  const tooLarge = () => new FabrivalSyntaxError('Too large.', {
    line: null, column: null
  });

  describe('.MAX_BITS', () => {
    test('is 2^29, half the bound of V8 on a `bigint`', () => {
      expect(FabricInt.MAX_BITS).toBe(2 ** 29);
    });

    test('is lowered while a `_testing_withMaxBits()` function runs, and restored after', () => {
      const result =
        FabricInt._testing_withMaxBits(8, () => FabricInt.MAX_BITS);

      expect(result).toBe(8);
      expect(FabricInt.MAX_BITS).toBe(2 ** 29);
    });

    test('is restored when a `_testing_withMaxBits()` function throws', () => {
      expect(() => FabricInt._testing_withMaxBits(8, () => {
        throw new Error('boom');
      })).toThrow('boom');
      expect(FabricInt.MAX_BITS).toBe(2 ** 29);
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

    test('takes no arguments', () => {
      expect(FabricInt.prototype['_model_op +'].length).toBe(0);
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

    test('takes no arguments', () => {
      expect(FabricInt.prototype['_model_op -'].length).toBe(0);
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
});
