import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `array`s: empty, of mixed elements, with holes singly and in
 * runs (adjacent runs, a run of 2^32 - 1, runs at either end), and the
 * malformed forms beside them.
 */
export class ArrayGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('arrays',
      '`array`s with holes singly and in runs, up to 2^32 - 1 long');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];

    for (const text of [
      '[]', '[1]', '[1, "x", null, @s, #0x[01], [2], {a: 3}]', '[hole]',
      '[hole, hole]', '[hole * 3]', '[hole * 2, hole * 3]', '[1, hole]',
      '[hole, 1]', '[hole * 0x10, 1]', '[hole * 1_000, 1, hole * 1_000]',
      '[hole * 65536]', '[1, hole * 4294967294]', '[hole * 4294967295]',
      '[[], [[]], [[], []]]', '[ 1 , 2 ]'
    ]) {
      result.push(this._prot_item('array', text));
    }

    for (const text of [
      '[1,]', '[,1]', '[1,,2]', '[hole * 0]', '[hole * -1]', '[hole * 1.5]',
      '[hole * 4294967296]', '[1, hole * 4294967295]', '[1', '1]', '[hole *]'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const elements = [];
    const length   = random.inRange(0, 12);

    for (let i = 0; i < length; i++) {
      elements.push(random.pick([
        '1', '-2', '3.5', '"s"', 'null', 'true', '@sym', '#0x[ff]', '[]',
        '{}', 'hole', `hole * ${random.inRange(1, 100_000)}`
      ]));
    }

    return this._prot_item('array', `[${elements.join(', ')}]`);
  }
}
