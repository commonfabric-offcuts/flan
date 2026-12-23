import {
  FabricFunction, FabricInt, FabricObject, IotaFactory
} from '@this/data-model';
import { FlanArgError } from '@this/error';

import { CallSite } from '#p/CallSite';
import { Frames } from '#p/Frames';

const SITE = new CallSite({ path: 'p', start: 1, length: 2 }, 'map');

/**
 * Calls a function with a given site as the one recorded for a call.
 *
 * @param {CallSite} site The site.
 * @param {() => void} fn The function.
 * @returns {?CallSite} The site which is recorded once it returns.
 */
const siteAfter = (site, fn) => {
  const state  = Frames.state;
  const before = state.callSite;

  state.callSite = site;

  try {
    fn();
    return state.callSite;
  } finally {
    state.callSite = before;
  }
};

describe('Frames', () => {
  test('has the note of a callback which `FabricObject` makes', () => {
    const site = siteAfter(SITE, () => FabricObject.noteCallback());

    expect(site?.isOf(SITE)).toBe(true);
    expect(site?.builtIns.map((f) => f.name)).toEqual(['map']);
  });

  test('has that of a method which gets the caller of an argument', () => {
    const func = new FabricFunction(
      new IotaFactory().makeIota('f'), 0, () => null);

    expect(siteAfter(SITE, () => FabricObject.callerForArg('map', 1, func))
      ?.builtIns.length).toBe(1);
    expect(siteAfter(SITE, () => {
      expect(() => FabricObject.callerForArg('map', 1, new FabricInt(1n)))
        .toThrow();
    })).toBe(SITE);
  });

  test('has none of a function which gets the caller of an argument for later', () => {
    const func = new FabricFunction(
      new IotaFactory().makeIota('f'), 0, () => null);

    expect(siteAfter(SITE, () => FabricObject.callerForLater('from', 1, func)))
      .toBe(SITE);
  });

  test('registers the note once and for all', () => {
    expect(() => FabricObject.registerCallbackNote(() => { /* None. */ }))
      .toThrow(FlanArgError);
  });
});
