import { FabricInteger } from '@this/data-model';
import { FabrivalSyntaxError } from '@this/error';

describe('FabricInteger', () => {
  const tooLarge = () => new FabrivalSyntaxError('Too large.', {
    line: null, column: null
  });

  describe('.MAX_BITS', () => {
    test('is the bound of V8 on a `bigint`', () => {
      expect(FabricInteger.MAX_BITS).toBe(2 ** 30);
    });

    test('is lowered while a `_testing_withMaxBits()` function runs, and restored after', () => {
      const result =
        FabricInteger._testing_withMaxBits(8, () => FabricInteger.MAX_BITS);

      expect(result).toBe(8);
      expect(FabricInteger.MAX_BITS).toBe(2 ** 30);
    });

    test('is restored when a `_testing_withMaxBits()` function throws', () => {
      expect(() => FabricInteger._testing_withMaxBits(8, () => {
        throw new Error('boom');
      })).toThrow('boom');
      expect(FabricInteger.MAX_BITS).toBe(2 ** 30);
    });
  });

  describe('.SURE_BITS', () => {
    test('is a length every engine holds', () => {
      expect(FabricInteger.SURE_BITS).toBe(2 ** 16);
    });

    test('is no more than the limit', () => {
      FabricInteger._testing_withMaxBits(8, () => {
        expect(FabricInteger.SURE_BITS).toBe(8);
      });
    });
  });

  describe('.convertWithin()', () => {
    test('returns what the conversion makes', () => {
      expect(FabricInteger.convertWithin(() => 255n, 8, 8, tooLarge))
        .toBe(255n);
    });

    test('refuses without converting when the least length is past the limit', () => {
      let   converted = false;
      const convert   = () => {
        converted = true;
        return 0n;
      };

      FabricInteger._testing_withMaxBits(8, () => {
        expect(() => FabricInteger.convertWithin(convert, 9, 12, tooLarge))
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
        () => FabricInteger.convertWithin(() => value, 0, 128, tooLarge);

      FabricInteger._testing_withMaxBits(8, () => {
        if (refused) {
          expect(convert).toThrow('Too large.');
        } else {
          expect(convert()).toBe(value);
        }
      });
    });

    test.each`
    error
    ${new RangeError('Maximum BigInt size exceeded')}
    ${new SyntaxError('Cannot convert 0x123 to a BigInt')}
    `('turns the engine\'s refusal, `$error`, into the error', ({ error }) => {
      const convert = () => {
        throw error;
      };

      expect(() => FabricInteger.convertWithin(convert, 0, 8, tooLarge))
        .toThrow('Too large.');
    });

    test('rethrows anything else the conversion throws', () => {
      const error   = new TypeError('Not that.');
      const convert = () => {
        throw error;
      };

      expect(() => FabricInteger.convertWithin(convert, 0, 8, tooLarge))
        .toThrow(error);
    });

    test('rethrows the engine\'s stack overflow, which is not a refusal', () => {
      // A conversion that runs out of stack, as one would for a caller that
      // left it too little.
      const convert = () => {
        const dive = () => dive() + 1n;
        return dive();
      };

      /** @type {*} */
      let thrown = null;

      try {
        FabricInteger.convertWithin(convert, 0, 8, tooLarge);
      } catch (e) {
        thrown = e;
      }

      expect(thrown).toBeInstanceOf(RangeError);
      expect(thrown.message).not.toBe('Too large.');
    });
  });
});
