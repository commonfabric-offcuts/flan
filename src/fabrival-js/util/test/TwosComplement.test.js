import { FabrivalArgumentError } from '@this/error';
import { TwosComplement } from '@this/util';


const bytes = (...values) => new Uint8Array(values);

describe('TwosComplement', () => {
  test.each`
    n                       | expected
    ${0n}                   | ${[0x00]}
    ${1n}                   | ${[0x01]}
    ${127n}                 | ${[0x7f]}
    ${128n}                 | ${[0x00, 0x80]}
    ${255n}                 | ${[0x00, 0xff]}
    ${256n}                 | ${[0x01, 0x00]}
    ${32767n}               | ${[0x7f, 0xff]}
    ${32768n}               | ${[0x00, 0x80, 0x00]}
    ${-1n}                  | ${[0xff]}
    ${-2n}                  | ${[0xfe]}
    ${-128n}                | ${[0x80]}
    ${-129n}                | ${[0xff, 0x7f]}
    ${-256n}                | ${[0xff, 0x00]}
    ${-32768n}              | ${[0x80, 0x00]}
    ${-32769n}              | ${[0xff, 0x7f, 0xff]}
    ${(1n << 64n)}          | ${[0x01, 0, 0, 0, 0, 0, 0, 0, 0]}
    ${-(1n << 64n)}         | ${[0xff, 0, 0, 0, 0, 0, 0, 0, 0]}
  `('converts $n both ways', ({ n, expected }) => {
    const got = TwosComplement.fromBigint(n);

    expect([...got]).toStrictEqual(expected);
    expect(TwosComplement.isMinimal(got)).toBe(true);
    expect(TwosComplement.toBigint(got)).toBe(n);
  });

  test('reads non-minimal bytes as the same value', () => {
    expect(TwosComplement.toBigint(bytes(0x00, 0x00, 0x05))).toBe(5n);
    expect(TwosComplement.toBigint(bytes(0xff, 0xff, 0xfb))).toBe(-5n);
  });

  test.each`
    input                 | minimal
    ${[]}                 | ${false}
    ${[0x00]}             | ${true}
    ${[0xff]}             | ${true}
    ${[0x00, 0x00]}       | ${false}
    ${[0x00, 0x7f]}       | ${false}
    ${[0x00, 0x80]}       | ${true}
    ${[0xff, 0xff]}       | ${false}
    ${[0xff, 0x80]}       | ${false}
    ${[0xff, 0x7f]}       | ${true}
    ${[0x01, 0x00]}       | ${true}
  `('judges $input minimal: $minimal', ({ input, minimal }) => {
    expect(TwosComplement.isMinimal(bytes(...input))).toBe(minimal);
  });

  test('rejects bad arguments', () => {
    expect(() => TwosComplement.fromBigint(5)).toThrow(FabrivalArgumentError);
    expect(() => TwosComplement.toBigint([5])).toThrow(FabrivalArgumentError);
    expect(() => TwosComplement.toBigint(bytes()))
      .toThrow(FabrivalArgumentError);
    expect(() => TwosComplement.isMinimal('x')).toThrow(FabrivalArgumentError);
  });
});
