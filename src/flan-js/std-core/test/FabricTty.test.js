import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricFunction, FabricInt, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FabricTty } from '@this/std-core';
import { DefaultPalette } from '@this/std-tty';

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
  test('`RECORD` is `core:tty`\'s built-in members: the palettes and `modeOf`', () => {
    const record = FabricTty.RECORD;

    expect([...record.keys()]).toStrictEqual(['defaultPalettes', 'modeOf']);
    expect(record.getElseNull('modeOf')).toBeInstanceOf(FabricFunction);
    expect(/** @type {*} */ (record.getElseNull('modeOf')).iota.sequence)
      .toBeLessThan(0n);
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
    ${new FabricInt(1n)}     | ${'Argument 1 of `modeOf()` must be a `String` or a `Record`; got a value of class `Int`.'}
    ${new FabricString('x')} | ${/^Argument 1 of `modeOf\(\)` must be a color: Invalid color/}
  `('throws for $color', ({ color, message }) => {
    expect(() => call('modeOf', color)).toThrow(message);
  });
});
