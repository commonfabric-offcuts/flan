import { FlanArgError } from '@this/error';

import { FloatBits } from '#p/FloatBits';

describe('FloatBits', () => {
  test.each`
    x          | high          | low
    ${1}       | ${0x3ff00000} | ${0}
    ${-2}      | ${0xc0000000} | ${0}
    ${0.1}     | ${0x3fb99999} | ${0x9999999a}
    ${-0}      | ${0x80000000} | ${0}
    ${5e-324}  | ${0}          | ${1}
    ${Infinity} | ${0x7ff00000} | ${0}
  `('reads and writes the words of $x', ({ x, high, low }) => {
    expect(FloatBits.high(x)).toBe(high);
    expect(FloatBits.low(x)).toBe(low);
    expect(FloatBits.fromWords(high, low)).toBe(x);
    expect(FloatBits.bits(x)).toBe((BigInt(high) << 32n) | BigInt(low));
    expect(FloatBits.fromBits(FloatBits.bits(x))).toBe(x);
  });

  test('makes every power of two which is a `number`', () => {
    let value = 1;

    for (let k = 0; k <= 1023; k++) {
      expect(FloatBits.pow2(k)).toBe(value);
      value *= 2;
    }

    value = 1;

    for (let k = 0; k >= -1074; k--) {
      expect(FloatBits.pow2(k)).toBe(value);
      value /= 2;
    }
  });

  test.each`
    text                         | expected
    ${'0x1p+0'}                  | ${1}
    ${'0x1p0'}                   | ${1}
    ${'0x0p+0'}                  | ${0}
    ${'0'}                       | ${0}
    ${'0x1.8p+1'}                | ${3}
    ${'-0x1.4p-1'}               | ${-0.625}
    ${'0x1.fffffffffffffp+1023'} | ${Number.MAX_VALUE}
    ${'0x1p-1074'}               | ${5e-324}
    ${'0x1.6a09e667f3bcdp+0'}    | ${Math.SQRT2}
    ${'0x1.62e42fefa39efp-1'}    | ${Math.LN2}
  `('reads the C constant $text', ({ text, expected }) => {
    expect(FloatBits.fromHex(text)).toBe(expected);
  });

  test.each`
    text
    ${'1.5'}
    ${'0x1.8'}
    ${'0x1.00000000000001p+0'}
    ${'0x1p+1024'}
    ${'0x1p-1075'}
  `('rejects $text, which is not a `number` exactly', ({ text }) => {
    expect(() => FloatBits.fromHex(text)).toThrow(FlanArgError);
  });

  test('reads a table of constants in its shape', () => {
    const table = FloatBits.fromHexTable(['0x1p+1', ['0x1p-1', '0']]);

    expect(table).toStrictEqual([2, [0.5, 0]]);
    expect(Object.isFrozen(table)).toBe(true);
    expect(Object.isFrozen(table[1])).toBe(true);
  });

  test('counts leading and trailing zero bits', () => {
    for (let k = 0; k < 64; k++) {
      const u = 1n << BigInt(k);

      expect(FloatBits.leadingZeros64(u)).toBe(63 - k);
      expect(FloatBits.leadingZeros64((u << 1n) - 1n)).toBe(63 - k);
      expect(FloatBits.trailingZeros64(u)).toBe(k);
      expect(FloatBits.trailingZeros64(BigInt.asUintN(64, -u))).toBe(k);
    }
  });
});
