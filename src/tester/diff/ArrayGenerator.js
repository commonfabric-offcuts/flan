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
      '[]', '[1]', '[1, "x", null, @s, #0x[01], [2], {a: 3}]', '[void]',
      '[void, void]', '[void * 3]', '[void * 2, void * 3]', '[1, void]',
      '[void, 1]', '[void * 0x10, 1]', '[void * 1_000, 1, void * 1_000]',
      '[void * 65536]', '[1, void * 4294967294]', '[void * 4294967295]',
      '[[], [[]], [[], []]]', '[ 1 , 2 ]'
    ]) {
      result.push(this._prot_item('array', text));
    }

    for (const text of [
      '[1,]', '[,1]', '[1,,2]', '[void * 0]', '[void * -1]', '[void * 1.5]',
      '[void * 4294967296]', '[1, void * 4294967295]', '[1', '1]', '[void *]'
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
        '{}', 'void', `void * ${random.inRange(1, 100_000)}`
      ]));
    }

    return this._prot_item('array', `[${elements.join(', ')}]`);
  }
}
