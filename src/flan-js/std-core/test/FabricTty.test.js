import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricFunction, FabricInt, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { FabricTty } from '@this/std-core';
import { DefaultPalette, DepthColor } from '@this/std-tty';

const parse = (text) => Fval1Parser.parseOne(text);

/**
 * Calls one of the functions `core:tty` holds.
 *
 * @param {string} name The function's name.
 * @param {...*} args The arguments.
 * @returns {*} What it returns.
 */
const call = (name, ...args) =>
  /** @type {FabricFunction} */ (FabricTty.RECORD.getElseNull(name))
    .call(args);

describe('FabricTty', () => {
  test('`RECORD` is `core:tty`: the palettes and three functions', () => {
    const record = FabricTty.RECORD;

    expect([...record.keys()]).toStrictEqual(
      ['defaultPalettes', 'modeOf', 'overlayPalette', 'resolvePalette']);
    expect(record.getElseNull('modeOf')).toBeInstanceOf(FabricFunction);
    expect(/** @type {*} */ (record.getElseNull('resolvePalette')).iota
      .sequence).toBe(-21n);
  });

  test('holds `defaultPalettes`', () => {
    const palettes = /** @type {FabricRecord} */ (
      FabricTty.RECORD.getElseNull('defaultPalettes'));

    expect(palettes).toBeInstanceOf(FabricRecord);
    expect([...palettes.keys()].sort()).toStrictEqual(['dark', 'light']);
    expect(palettes.getElseNull('light')).toBe(DefaultPalette.LIGHT);
    expect(palettes.getElseNull('dark')).toBe(DefaultPalette.DARK);
  });
});

describe('FabricTty `resolvePalette`', () => {
  test.each(DepthColor.DEPTHS)('resolves as `DepthColor` does, at `%s`', (depth) => {
    const got = call('resolvePalette',
      DefaultPalette.LIGHT, new FabricSymbol(depth));

    expect(got.equals(DepthColor.resolvePalette(DefaultPalette.LIGHT, depth)))
      .toBe(true);
  });

  test.each`
    palette                         | depth                       | message
    ${new FabricInt(1n)}            | ${new FabricSymbol('rgb')}  | ${'Argument 1 of `resolvePalette()` must be a value of type `record`; got `int`.'}
    ${parse('{ int: { color: "x" } }')} | ${new FabricSymbol('rgb')} | ${/^Argument 1 of `resolvePalette\(\)` must be a palette record: Invalid color/}
    ${parse('{}')}                  | ${new FabricString('rgb')}  | ${'Argument 2 of `resolvePalette()` must be a value of type `symbol`; got `string`.'}
    ${parse('{}')}                  | ${new FabricSymbol('none')} | ${'Argument 2 of `resolvePalette()` must be `@ansi16`, `@xterm256`, or `@rgb`; got `@none`.'}
  `('rejects ($palette, $depth)', ({ palette, depth, message }) => {
    expect(() => call('resolvePalette', palette, depth))
      .toThrow(FlanRuntimeError);
    expect(() => call('resolvePalette', palette, depth)).toThrow(message);
  });
});

describe('FabricTty `overlayPalette`', () => {
  test('lays one palette record over another', () => {
    const got = call('overlayPalette',
      parse('{ int: { color: "red", bold: true }, key: { dim: true } }'),
      parse('{ int: { color: null }, key: null, string: { color: "blue" } }'));

    expect(got.equals(parse('{ int: { bold: true }, string: { color: "blue" } }')))
      .toBe(true);
  });

  test.each`
    palette             | overrides                | message
    ${new FabricInt(1n)} | ${parse('{}')}          | ${'Argument 1 of `overlayPalette()` must be a value of type `record`; got `int`.'}
    ${parse('{}')}      | ${parse('{ bogus: {} }')} | ${'Argument 2 of `overlayPalette()` must be a palette record: Unknown span kind: `bogus`.'}
  `('rejects ($palette, $overrides)', ({ palette, overrides, message }) => {
    expect(() => call('overlayPalette', palette, overrides))
      .toThrow(message);
  });
});

describe('FabricTty `modeOf`', () => {
  test.each`
    text            | mode
    ${'"#ffffff"'}  | ${'light'}
    ${'"#000000"'}  | ${'dark'}
    ${'"xterm255"'} | ${'light'}
    ${'{ ansi16: "black", rgb: "#f0f0f0" }'} | ${'light'}
  `('judges $text `@$mode`', ({ text, mode }) => {
    expect(call('modeOf', parse(text)))
      .toStrictEqual(new FabricSymbol(mode));
  });

  test.each`
    color                    | message
    ${new FabricInt(1n)}     | ${'Argument 1 of `modeOf()` must be a value of type `string` or `record`; got `int`.'}
    ${new FabricString('x')} | ${/^Argument 1 of `modeOf\(\)` must be a color: Invalid color/}
  `('rejects $color', ({ color, message }) => {
    expect(() => call('modeOf', color)).toThrow(message);
  });
});
