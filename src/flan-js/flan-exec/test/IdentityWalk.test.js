import {
  FabricArray, FabricInt, FabricIota, FabricMessage, FabricPickle,
  FabricRecord, FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';

import { IdentityWalk } from '#p/IdentityWalk';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/** @type {IotaFactory} The maker of the `iota`s in the values walked. */
const IOTAS = new IotaFactory();

/**
 * Makes an `int` value.
 *
 * @param {number} n The number.
 * @returns {FabricInt} The value.
 */
const int = (n) => new FabricInt(BigInt(n));

/**
 * Walks a value, replacing each `iota` by a string of its name, and noting
 * each value the function is called with.
 *
 * @param {BaseFabricValue} value The value.
 * @returns {{ result: BaseFabricValue, seen: Array<BaseFabricValue> }} What
 *   the walk gives, and the values the function was called with, in order.
 */
function walk(value) {
  /** @type {Array<BaseFabricValue>} */
  const seen   = [];
  const result = IdentityWalk.mapped(value, (v) => {
    seen.push(v);
    return new FabricString(/** @type {FabricIota} */ (v).name ?? '');
  });

  return { result, seen };
}

describe('IdentityWalk', () => {
  test('gives data as itself, calling the function for nothing', () => {
    const value = new FabricRecord([
      ['a', new FabricArray([int(1), new FabricPickle(new FabricSymbol('T@1'),
        new FabricArray([int(2)]))])],
      ['b', new FabricMessage(new FabricSymbol('m'), new FabricArray([int(3)]),
        new FabricRecord([['k', int(4)]]))]
    ]);
    const { result, seen } = walk(value);

    expect(result).toBe(value);
    expect(seen).toStrictEqual([]);
  });

  test('replaces an identity-bearing value by what the function gives', () => {
    const iota = IOTAS.makeIota('x');

    expect(walk(iota).result).toStrictEqual(new FabricString('x'));
  });

  test('makes again only the containers on the way to what it replaces', () => {
    const iota  = IOTAS.makeIota('x');
    const other = new FabricArray([int(1)]);
    const value = new FabricRecord([
      ['a', other],
      ['b', new FabricArray([int(2), iota])]
    ]);
    const { result } = walk(value);

    expect(result).toStrictEqual(new FabricRecord([
      ['a', new FabricArray([int(1)])],
      ['b', new FabricArray([int(2), new FabricString('x')])]
    ]));
    expect(/** @type {FabricRecord} */ (result).getElseNull('a')).toBe(other);
  });

  test('replaces in a pickle\'s payload and a message\'s arguments', () => {
    const tag     = new FabricSymbol('T@1');
    const name    = new FabricSymbol('m');
    const pickle  = new FabricPickle(tag, IOTAS.makeIota('p'));
    const message = new FabricMessage(name,
      new FabricArray([IOTAS.makeIota('a')]),
      new FabricRecord([['k', IOTAS.makeIota('k')]]));
    const onlyArg = new FabricMessage(name,
      new FabricArray([IOTAS.makeIota('a')]),
      new FabricRecord([['k', int(1)]]));

    expect(walk(pickle).result)
      .toStrictEqual(new FabricPickle(tag, new FabricString('p')));
    expect(walk(message).result).toStrictEqual(new FabricMessage(name,
      new FabricArray([new FabricString('a')]),
      new FabricRecord([['k', new FabricString('k')]])));
    expect(/** @type {FabricMessage} */ (walk(onlyArg).result).keywords)
      .toBe(onlyArg.keywords);
  });

  test('keeps an array\'s holes', () => {
    const builder = new FabricArray.Builder();

    builder.addHoles(3);
    builder.addElement(IOTAS.makeIota('x'));
    builder.addHoles(2);
    builder.addElement(int(1));

    const expected = new FabricArray.Builder();

    expected.addHoles(3);
    expected.addElement(new FabricString('x'));
    expected.addHoles(2);
    expected.addElement(int(1));

    expect(walk(builder.build()).result).toStrictEqual(expected.build());
  });

  test('calls the function depth first, in order', () => {
    const [a, b, c, d] =
      ['a', 'b', 'c', 'd'].map((n) => IOTAS.makeIota(n));
    const value = new FabricArray([
      new FabricRecord([['x', a], ['y', new FabricArray([b])]]),
      new FabricMessage(new FabricSymbol('m'), new FabricArray([c]),
        new FabricRecord([['k', d]]))
    ]);

    expect(walk(value).seen).toStrictEqual([a, b, c, d]);
  });

  test('gives the value as itself when the function gives each back', () => {
    const value = new FabricArray([new FabricArray([IOTAS.makeIota('x')])]);

    expect(IdentityWalk.mapped(value, (v) => v)).toBe(value);
  });

  test('walks a value nested deeper than the engine\'s stack would allow', () => {
    const depth = 200_000;
    /** @type {BaseFabricValue} */
    let value = IOTAS.makeIota('x');

    for (let i = 0; i < depth; i++) {
      value = new FabricArray([value]);
    }

    /** @type {BaseFabricValue} */
    let inner = walk(value).result;

    for (let i = 0; i < depth; i++) {
      inner = /** @type {BaseFabricValue} */
        (/** @type {FabricArray} */ (inner).getElseNull(0));
    }

    expect(inner).toStrictEqual(new FabricString('x'));
  });
});
