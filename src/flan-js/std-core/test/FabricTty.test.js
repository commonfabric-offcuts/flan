import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricInstance, FabricInt, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { FabricCore } from '@this/std-builtins';
import { FabricTty } from '@this/std-core';
import { DefaultPalette, DepthColor } from '@this/std-tty';

const parse = (text) => Fval1Parser.parseOne(text);
const tty   = /** @type {*} */ (FabricTty.INSTANCE);

describe('FabricTty', () => {
  test('is `core.tty`, an instance tagged `core.Tty`', () => {
    const core = /** @type {*} */ (FabricCore.INSTANCE);

    expect(core['_model_get tty']()).toBe(FabricTty.INSTANCE);
    expect(core.payload.getElseNull('tty')).toBe(FabricTty.INSTANCE);
    expect(FabricTty.INSTANCE).toBeInstanceOf(FabricInstance);
    expect(FabricTty.INSTANCE.tag).toStrictEqual(new FabricSymbol('core.Tty'));
  });

  test('holds `defaultPalettes`, in its payload and by its getter', () => {
    const palettes = tty['_model_get defaultPalettes']();

    expect(palettes).toBeInstanceOf(FabricRecord);
    expect(/** @type {*} */ (FabricTty.INSTANCE.payload)
      .getElseNull('defaultPalettes')).toBe(palettes);
    expect([...palettes.keys()].sort()).toStrictEqual(['dark', 'light']);
    expect(palettes.getElseNull('light')).toBe(DefaultPalette.LIGHT);
    expect(palettes.getElseNull('dark')).toBe(DefaultPalette.DARK);
  });
});

describe('FabricTty `resolvePalette`', () => {
  test.each(DepthColor.DEPTHS)('resolves as `DepthColor` does, at `%s`', (depth) => {
    const got = tty._model_resolvePalette(
      DefaultPalette.LIGHT, new FabricSymbol(depth));

    expect(got.equals(DepthColor.resolvePalette(DefaultPalette.LIGHT, depth)))
      .toBe(true);
  });

  test.each`
    palette                         | depth                       | message
    ${new FabricInt(1n)}            | ${new FabricSymbol('rgb')}  | ${'Argument 1 of `.resolvePalette()` must be a value of type `record`; got `int`.'}
    ${parse('{ int: { color: "x" } }')} | ${new FabricSymbol('rgb')} | ${/^Argument 1 of `.resolvePalette\(\)` must be a palette record: Invalid color/}
    ${parse('{}')}                  | ${new FabricString('rgb')}  | ${'Argument 2 of `.resolvePalette()` must be a value of type `symbol`; got `string`.'}
    ${parse('{}')}                  | ${new FabricSymbol('none')} | ${'Argument 2 of `.resolvePalette()` must be `@ansi16`, `@xterm256`, or `@rgb`; got `@none`.'}
  `('rejects ($palette, $depth)', ({ palette, depth, message }) => {
    expect(() => tty._model_resolvePalette(palette, depth))
      .toThrow(FlanRuntimeError);
    expect(() => tty._model_resolvePalette(palette, depth)).toThrow(message);
  });
});

describe('FabricTty `overlayPalette`', () => {
  test('lays one palette record over another', () => {
    const got = tty._model_overlayPalette(
      parse('{ int: { color: "red", bold: true }, key: { dim: true } }'),
      parse('{ int: { color: null }, key: null, string: { color: "blue" } }'));

    expect(got.equals(parse('{ int: { bold: true }, string: { color: "blue" } }')))
      .toBe(true);
  });

  test.each`
    palette             | overrides                | message
    ${new FabricInt(1n)} | ${parse('{}')}          | ${'Argument 1 of `.overlayPalette()` must be a value of type `record`; got `int`.'}
    ${parse('{}')}      | ${parse('{ bogus: {} }')} | ${'Argument 2 of `.overlayPalette()` must be a palette record: Unknown span kind: `bogus`.'}
  `('rejects ($palette, $overrides)', ({ palette, overrides, message }) => {
    expect(() => tty._model_overlayPalette(palette, overrides))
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
    expect(tty._model_modeOf(parse(text)))
      .toStrictEqual(new FabricSymbol(mode));
  });

  test.each`
    color                    | message
    ${new FabricInt(1n)}     | ${'Argument 1 of `.modeOf()` must be a value of type `string` or `record`; got `int`.'}
    ${new FabricString('x')} | ${/^Argument 1 of `.modeOf\(\)` must be a color: Invalid color/}
  `('rejects $color', ({ color, message }) => {
    expect(() => tty._model_modeOf(color)).toThrow(message);
  });
});
