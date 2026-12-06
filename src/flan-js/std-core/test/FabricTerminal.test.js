import { FabricBoolean, FabricIota, FabricString } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { FlanRuntime, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricTerminal } from '@this/std-core';

/** @typedef {import('@this/flan-exec').Environment} Environment */

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would import
 * them (from `cap:` and `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of ['exit', 'fileSystem', 'iota', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Makes a terminal facility which records how often it is asked each thing.
 *
 * @param {boolean} present What `isPresent()` answers.
 * @param {?{ r: number, g: number, b: number }} color What
 *   `queryBackground()` answers.
 * @returns {{ facility: object, counts: { present: number, query: number } }}
 *   The facility, and the counts.
 */
const facilityOf = (present, color) => {
  const counts   = { present: 0, query: 0 };
  const facility = Object.freeze({
    isPresent: () => {
      counts.present++;
      return present;
    },
    queryBackground: () => {
      counts.query++;
      return color;
    }
  });

  return { facility, counts };
};

/**
 * Makes a terminal object over a facility.
 *
 * @param {?object} facility The facility, or `null` for none.
 * @returns {FabricTerminal} The terminal object.
 */
const terminalWith = (facility) =>
  new FabricTerminal(new FabricIota(-18n, 'terminal'), facility);

/**
 * Gets the background a terminal object's query gives, as a JS string, or
 * `null` for `void`.
 *
 * @param {FabricTerminal} terminal The terminal object.
 * @returns {?string} The answer.
 */
const backgroundOf = (terminal) => {
  const got = terminal._model_queryBackground();

  return (got === null) ? null : /** @type {FabricString} */ (got).value;
};

describe('FabricTerminal', () => {
  test('is an object of class `Terminal`, with the sequence number -17', () => {
    const terminal = terminalWith(null);

    expect(terminal['_model_get class']()).toBe(FabricTerminal.CLASS);
    expect(terminal.className).toBe('Terminal');
    expect(FabricTerminal.CLASS.name).toBe('Terminal');
    expect(FabricTerminal.CLASS.iota.sequence).toBe(-17n);
    expect(FabricTerminal.NAME).toBe('terminal');
  });

  test('checks its facility', () => {
    const iota = new FabricIota(-18n, 'terminal');

    expect(() => new FabricTerminal(iota, /** @type {*} */ ({})))
      .toThrow(FlanArgError);
    expect(() => new FabricTerminal(iota,
      /** @type {*} */ ({ isPresent: () => true })))
      .toThrow(FlanArgError);
    expect(() => new FabricTerminal(iota,
      /** @type {*} */ ({ queryBackground: () => null })))
      .toThrow(FlanArgError);
  });

  test('with no facility, is not present and gives no background', () => {
    const terminal = terminalWith(null);

    expect(terminal['_model_get isPresent']()).toBe(FabricBoolean.FALSE);
    expect(terminal._model_queryBackground()).toBeNull();
  });

  test('with a facility that says none, does not ask for the background', () => {
    const { facility, counts } = facilityOf(false, { r: 1, g: 2, b: 3 });
    const terminal             = terminalWith(facility);

    expect(terminal['_model_get isPresent']()).toBe(FabricBoolean.FALSE);
    expect(terminal._model_queryBackground()).toBeNull();
    expect(counts.query).toBe(0);
  });

  test.each`
    label                    | color                              | expected
    ${'black'}               | ${{ r: 0, g: 0, b: 0 }}            | ${'#000000'}
    ${'white'}               | ${{ r: 255, g: 255, b: 255 }}      | ${'#ffffff'}
    ${'small components'}    | ${{ r: 1, g: 10, b: 15 }}          | ${'#010a0f'}
    ${'mixed'}               | ${{ r: 0x1e, g: 0x1e, b: 0x2e }}   | ${'#1e1e2e'}
    ${'no answer'}           | ${null}                            | ${null}
  `('present, with $label, gives $expected', ({ color, expected }) => {
    const { facility } = facilityOf(true, color);
    const terminal     = terminalWith(facility);

    expect(terminal['_model_get isPresent']()).toBe(FabricBoolean.TRUE);
    expect(backgroundOf(terminal)).toBe(expected);
  });

  test('asks whether it is present once, and for the background on each call', () => {
    const { facility, counts } = facilityOf(true, { r: 9, g: 9, b: 9 });
    const terminal             = terminalWith(facility);

    terminal['_model_get isPresent']();
    terminal['_model_get isPresent']();
    backgroundOf(terminal);
    backgroundOf(terminal);
    expect(counts.present).toBe(1);
    expect(counts.query).toBe(2);
  });

  test('is `terminal` in a vat, given or not given a facility', () => {
    const run = (vat, text) => FlanRuntime
      .prepareExpression(FlanParser.parseExpression(text))
      .evaluateElseNull(envOf(vat));
    const { facility } = facilityOf(true, { r: 0xab, g: 0xcd, b: 0xef });
    const withOne      = new Vat(StandardImports.of({ terminal: facility }));
    const withNone     = new Vat(StandardImports.of());

    expect(run(withOne, 'terminal.isPresent')).toBe(FabricBoolean.TRUE);
    expect(run(withOne, 'terminal.queryBackground()')?.equals(
      FabricString.from('#abcdef'))).toBe(true);
    expect(run(withNone, 'terminal.isPresent')).toBe(FabricBoolean.FALSE);
    expect(run(withNone, 'terminal.queryBackground()')).toBeNull();
    expect(run(withNone, 'terminal.class == intrinsics.Terminal'))
      .toBe(FabricBoolean.TRUE);
  });
});
