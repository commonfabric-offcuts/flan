import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `int`s at their edges: around 2^53, ±2^63, 2^64, and
 * 2^256, with thousands of digits, and in each literal form (decimal, hex,
 * binary, signed, with `_` spacing), with the malformed forms beside them.
 */
export class IntGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('ints',
      '`int`s around 2^53, 2^63, 2^64, and 2^256, of thousands of digits, '
      + 'and in every literal form');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];

    for (const bits of [0n, 7n, 8n, 31n, 32n, 53n, 63n, 64n, 128n, 256n]) {
      const p = 2n ** bits;

      for (const n of [p - 1n, p, p + 1n]) {
        result.push(this._prot_item('int', String(n)));
        result.push(this._prot_item('int', String(-n)));
      }
    }

    for (const text of [
      '+5', '-0', '+0', '0x0', '0xff', '0XFF', '-0x8000000000000000',
      '0x_ff', '0b0', '0B101', '-0b1', '1_000_000', '1__0', '0x00ff',
      `0x${'f'.repeat(64)}`, `-0b1${'0'.repeat(255)}`,
      '9'.repeat(1000), `-${'9'.repeat(5000)}`, `1${'0'.repeat(3000)}`
    ]) {
      result.push(this._prot_item('int', text));
    }

    for (const text of [
      '007', '00', '-01', '+-1', '0x', '0b', '0x_', '_1', '1_', '0b2',
      '0xg', '- 1'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const digits = random.digits(random.pick([1, 5, 16, 19, 20, 40, 400]));
    const sign   = random.pick(['', '-', '+']);

    return this._prot_item('int', `${sign}${digits}`);
  }
}
