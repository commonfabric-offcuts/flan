import {
  FabricFunction, FabricInt, FabricObject, IotaFactory
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { FabricDataFormat } from '@this/std-builtins';
import { FabricGuards } from '@this/std-core';

import { CallSite } from '#p/CallSite';
import { Frames } from '#p/Frames';

/**
 * Runs a function with a given factory as that of the vat being evaluated in.
 *
 * @param {IotaFactory} iotaFactory The factory.
 * @param {() => *} fn The function.
 * @returns {*} What the function returns.
 */
const inVatOf = (iotaFactory, fn) => {
  const state  = Frames.state;
  const before = state.iotaFactory;

  state.iotaFactory = iotaFactory;

  try {
    return fn();
  } finally {
    state.iotaFactory = before;
  }
};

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

  test('captures the frame of the built-in being called, but for a check of an argument', () => {
    const namesOf = () => Frames.captureInBuiltIn().map((f) => f.name);

    siteAfter(SITE, () => expect(namesOf()).toEqual(['map', null]));

    Frames.state.isCheckingArg = true;

    try {
      siteAfter(SITE, () => expect(namesOf()).toEqual([null]));
    } finally {
      Frames.state.isCheckingArg = false;
    }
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

  test('has the `IotaFactory` which `FabricDataFormat` makes a reader with', () => {
    const iotas = new IotaFactory();

    expect(inVatOf(iotas, () => FabricDataFormat.currentIotaFactory()))
      .toBe(iotas);
    expect(() => FabricDataFormat.currentIotaFactory()).toThrow(FlanArgError);
  });

  test('has it back after a `_testing_withIotaFactory()` function returns or throws', () => {
    const iotas      = new IotaFactory();
    const testIotas  = new IotaFactory();
    const isInEffect = () =>
      (inVatOf(iotas, () => FabricDataFormat.currentIotaFactory()) === iotas);

    expect(FabricDataFormat._testing_withIotaFactory(testIotas,
      () => FabricDataFormat.currentIotaFactory())).toBe(testIotas);
    expect(isInEffect()).toBe(true);

    expect(() => FabricDataFormat._testing_withIotaFactory(testIotas, () => {
      throw new Error('on purpose');
    })).toThrow('on purpose');
    expect(isInEffect()).toBe(true);
  });

  test('registers each of its functions once and for all', () => {
    expect(() => FabricObject.registerCallbackNote(() => { /* None. */ }))
      .toThrow(FlanArgError);
    expect(() => FabricDataFormat.registerIotaFactory(() => null))
      .toThrow(FlanArgError);
    expect(() => FabricGuards.registerIotaFactory(() => null))
      .toThrow(FlanArgError);
  });
});
