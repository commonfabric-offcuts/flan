import { FabricArray, FabricInt, IotaFactory } from '@this/data-model';
import { FabricForwarder } from '@this/std-core';

const ONE = new FabricInt(1n);
const TWO = new FabricInt(2n);

/**
 * Makes a forwarder whose cross-vat calls are recorded, and each answered by
 * the doubled second argument.
 *
 * @param {Array<Array<*>>} calls Where to record each call: the method's
 *   name, the positional arguments, and the count of keyword arguments.
 * @returns {FabricForwarder} The forwarder.
 */
const forwarderOf = (calls) => new FabricForwarder(
  new IotaFactory().makeIota('far'), null,
  (name, args, keywords) => {
    calls.push([name, args, keywords.size]);
    return new FabricInt(
      /** @type {FabricInt} */ (args[1]).value * 2n);
  });

describe('callerElseNull()', () => {
  test('makes a cross-vat call of the method `op ()`', () => {
    const calls  = [];
    const caller = forwarderOf(calls).callerElseNull();

    expect(caller?.([ONE, TWO])).toStrictEqual(new FabricInt(4n));
    expect(calls).toStrictEqual([['op ()', [ONE, TWO], 0]]);
  });

  test('lets a built-in method call a forwarder it is given', () => {
    const calls  = [];
    const result = new FabricArray([ONE, TWO])._model_map(forwarderOf(calls));

    expect(result).toStrictEqual(
      new FabricArray([TWO, new FabricInt(4n)]));
    expect(calls.map(([name]) => name)).toStrictEqual(['op ()', 'op ()']);
  });
});
