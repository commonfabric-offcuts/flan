import { constants } from 'node:os';
import { getSystemErrorMap } from 'node:util';

import { HostErrorCode } from '#p/HostErrorCode';

/** @type {Record<string, number>} This system's numbers, by name. */
const NUMBERS = /** @type {*} */ (constants.errno);

/**
 * Makes an error as Node does for a failed call, with what Node names it by.
 *
 * @param {number} number The host's number for the error.
 * @param {string} [unknown] The code which Node gives one that it has no name
 *   for.
 * @returns {Error} The error.
 */
const nodeError = (number, unknown = `Unknown system error -${number}`) => {
  const code = getSystemErrorMap().get(-number)?.[0] ?? unknown;

  return Object.assign(
    new Error(`${code}: what Node says, read`), { code, errno: -number });
};

describe('ofElseNull()', () => {
  test.each(HostErrorCode.NAMES.filter((name) => name in NUMBERS))('gives `%s` for this system\'s number for it', (name) => {
    const number = NUMBERS[name];

    expect(HostErrorCode.ofElseNull(nodeError(number))).toBe(name);
    expect(HostErrorCode.ofElseNull(nodeError(number, 'UNKNOWN'))).toBe(name);
  });

  test('has no name which neither Node nor this system has', () => {
    const own = [...getSystemErrorMap().values()].map(([name]) => name);

    expect(HostErrorCode.NAMES.filter(
      (name) => !(name in NUMBERS) && !own.includes(name))).toStrictEqual([]);
  });

  test('gives a name which Node has as it is, whatever the number', () => {
    expect(HostErrorCode.ofElseNull({ code: 'EHOSTDOWN', errno: -9999 }))
      .toBe('EHOSTDOWN');
  });

  test('gives one name for two which are one error', () => {
    const { EOPNOTSUPP, EWOULDBLOCK } = NUMBERS;

    expect(HostErrorCode.ofElseNull(nodeError(EOPNOTSUPP))).toBe('ENOTSUP');
    expect(HostErrorCode.ofElseNull(nodeError(EWOULDBLOCK))).toBe('EAGAIN');
  });

  test('gives the number of an error with none of the names', () => {
    expect(HostErrorCode.ofElseNull(nodeError(9999))).toBe('ERRNO_9999');
    expect(HostErrorCode.ofElseNull({ code: 'EFTYPE', errno: -79 }))
      .toBe('ERRNO_79');
  });

  test('gives an error of Node\'s own its code', () => {
    expect(HostErrorCode.ofElseNull({ code: 'ERR_INVALID_ARG_VALUE' }))
      .toBe('ERR_INVALID_ARG_VALUE');
  });

  test('gives `null` for anything with no code', () => {
    for (const thrown of [new RangeError('x'), 'EIO', null, undefined, {}]) {
      expect(HostErrorCode.ofElseNull(thrown)).toBeNull();
    }
  });
});

describe('naming()', () => {
  test('returns what the call does', () => {
    expect(HostErrorCode.naming(() => 'x')).toBe('x');
  });

  test('throws an error which Node has no name for with its name', () => {
    expect(() => HostErrorCode.naming(() => {
      throw nodeError(NUMBERS.EDQUOT);
    })).toThrow(expect.objectContaining({ code: 'EDQUOT' }));
  });

  test('throws anything else as it is', () => {
    for (const thrown of [nodeError(NUMBERS.EIO), new RangeError('x')]) {
      let caught = null;

      try {
        HostErrorCode.naming(() => { throw thrown; });
      } catch (e) {
        caught = e;
      }

      expect(caught).toBe(thrown);
    }
  });
});
