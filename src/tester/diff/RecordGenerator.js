import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `record`s: with keys in identifier and tag form and out of
 * it (quoted words, whole numbers and numbers that are not, empty, with
 * escapes and lone surrogates, with `_` in them, at an identifier's length
 * limit), in and out of order, and the malformed forms (a duplicate key,
 * among others) beside them.
 */
export class RecordGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('records',
      '`record`s with keys in and out of identifier and tag form, in and '
      + 'out of order');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];

    for (const key of [
      'a', 'abc1', 'Tag@1', 'com.example.Thing@2', '0', '123', '"01"',
      '"-1"', '"1.5"', '"9007199254740993"', '"a b"', '""', '"null"',
      '"true"', '"void"', '"1a"', '"é"', '"\\n"', '"\\u{d800}"',
      '"a-b"', '"a.b"', '"a@1"', 'a.b@1', `${'k'.repeat(100)}`,
      `"${'k'.repeat(101)}"`, '"\\u{0}"', '"🎉"', 'a_b', '_', '_1', '__',
      'x_', '__proto__', '_x.y_@1', '"a_b"', '"_x.y"', '"1_"',
      `${'_'.repeat(100)}`, `"${'_'.repeat(101)}"`
    ]) {
      result.push(this._prot_item('record', `{${key}: 1}`));
    }

    for (const text of [
      '{}', '{b: 1, a: 2}', '{a: 1, b: {c: [2, {d: null}]}}',
      '{"b": 1, "a": 2, "A": 3, "_": 4, "0": 5, "10": 6, "9": 7}',
      '{ a : 1 , b : 2 }'
    ]) {
      result.push(this._prot_item('record', text));
    }

    for (const text of [
      '{a: 1, a: 2}', '{a: 1, "a": 2}', '{a 1}', '{a: 1,}', '{,}', '{1a: 1}',
      '{01: 1}', '{a}', '{a: 1', `{${'k'.repeat(101)}: 1}`, '{@a: 1}',
      '{1_: 1}', `{${'_'.repeat(101)}: 1}`, '{_x.y: 1}', '{a: _1}'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const keys       = new Set();
    const properties = [];
    const size       = random.inRange(1, 10);

    while (keys.size < size) {
      const key = random.pick([
        () => `k${random.digits(3)}`,
        () => `"${random.digits(2)} ${random.digits(2)}"`,
        () => String(random.below(1000)),
        () => `T${random.digits(2)}@${random.inRange(1, 9)}`,
        () => `${random.pick(['_', 'k_', '_k'])}${random.digits(2)}`
      ])();

      if (!keys.has(key)) {
        keys.add(key);
        properties.push(`${key}: ${random.pick(['1', '"v"', '[]', 'null'])}`);
      }
    }

    return this._prot_item('record', `{${properties.join(', ')}}`);
  }
}
