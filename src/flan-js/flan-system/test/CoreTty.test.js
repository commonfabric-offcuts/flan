import { Fval1Parser } from '@this/codec-fval1';
import { FabricSymbol } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { SystemFlan } from '@this/flan-system';
import { SpanKind } from '@this/output';
import { DefaultPalette, DepthColor, Palette, Style } from '@this/std-tty';

// `core:tty`'s members written in Flan (`src/flan-system/core/tty.flan`),
// as the implementation's own code calls them, through its own vat.

const parse = (/** @type {string} */ text) => Fval1Parser.parseOne(text);

/**
 * Calls one of the source's functions.
 *
 * @param {string} name The function's name.
 * @param {Array<*>} args The arguments.
 * @returns {*} What it gives.
 */
const call = (name, args) => /** @type {*} */ (
  SystemFlan.coreSource('tty').getElseNull(name)).call(args);

const resolve = (/** @type {*} */ record, /** @type {string} */ depth) =>
  call('resolvePalette', [record, new FabricSymbol(depth)]);

const overlay = (/** @type {*} */ base, /** @type {*} */ overrides) =>
  call('overlayPalette', [base, overrides]);

const MODES = ['light', 'dark'];

describe('`core:tty` in Flan', () => {
  test('has the members written in Flan beside the built-in ones', () => {
    expect([...SystemFlan.coreSource('tty').keys()]).toStrictEqual(
      ['defaultPalettes', 'modeOf', 'overlayPalette', 'resolvePalette']);
  });
});

describe('resolvePalette()', () => {
  const record = parse(`{
    default: {},
    key:     { bold: true, color: { ansi16: "red", rgb: "#ee4444" } },
    string:  { color: "green", background: "#fff" },
    int:     { dim: true, color: null },
    type:    null
  }`);

  test.each`
    depth         | key           | string       | background
    ${'ansi16'}   | ${'red'}      | ${'green'}   | ${'brightWhite'}
    ${'xterm256'} | ${'xterm203'} | ${'xterm2'}  | ${'xterm231'}
    ${'rgb'}      | ${'#ee4444'}  | ${'#00cd00'} | ${'#ffffff'}
  `('makes each color the one it is at $depth', ({ depth, key, string, background }) => {
    const resolved = resolve(record, depth);
    const style    = (/** @type {string} */ kind) => resolved.getElseNull(kind);

    expect(style('key').getElseNull('color').value).toBe(key);
    expect(style('key').getElseNull('bold').value).toBe(true);
    expect(style('string').getElseNull('color').value).toBe(string);
    expect(style('string').getElseNull('background').value).toBe(background);
    expect(style('int').getElseNull('color').typeName).toBe('null');
    expect(style('int').getElseNull('dim').value).toBe(true);
    expect(style('type').typeName).toBe('null');
    expect(style('default').typeName).toBe('record');

    // The result is a palette record of the kind a renderer takes.
    const palette = Palette.fromValue(resolved);

    expect(palette.styleFor(SpanKind.KEY).color?.toValue().value).toBe(key);
    expect(palette.has('type')).toBe(false);
  });

  test.each(MODES)('resolves the default %s palette, every color the one color of the depth', (mode) => {
    for (const depth of DepthColor.DEPTHS) {
      const palette = Palette.fromValue(
        resolve(DefaultPalette.recordForMode(mode), depth));
      const colors  = palette.entries
        .flatMap(([name_unused, style]) => [style?.color, style?.background])
        .filter((color) => (color !== null) && (color !== undefined));

      expect(palette.entries).toContainEqual(['default', Style.EMPTY]);
      expect(colors.length).toBeGreaterThan(5);
      expect(colors.every((color) => color.form === depth)).toBe(true);
    }
  });

  test('resolves a color given per depth, and derives one given at one', () => {
    const colorOf = (/** @type {string} */ depth, /** @type {*} */ kind) =>
      Palette.fromValue(resolve(DefaultPalette.recordForMode('light'), depth))
        .styleFor(kind).color?.toValue().value;

    // `{ ansi16: "blue", rgb: "#5454b4" }`.
    expect(colorOf('ansi16', SpanKind.BOOLEAN)).toBe('blue');
    expect(colorOf('rgb', SpanKind.BOOLEAN)).toBe('#5454b4');
    expect(colorOf('xterm256', SpanKind.BOOLEAN)).toBe('xterm61');
    // `"xterm28"`.
    expect(colorOf('xterm256', SpanKind.STRING)).toBe('xterm28');
    expect(colorOf('rgb', SpanKind.STRING)).toBe('#008700');
    expect(colorOf('ansi16', SpanKind.STRING)).toBe('green');
    // `"red"`.
    expect(colorOf('ansi16', SpanKind.KEY)).toBe('red');
    expect(colorOf('xterm256', SpanKind.KEY)).toBe('xterm1');
    expect(colorOf('rgb', SpanKind.KEY)).toBe('#cd0000');
  });

  test.each`
    text                                           | message
    ${'1'}                                         | ${'must be a `Record`; got a value of class `Int`.'}
    ${'{ bogus: {} }'}                             | ${'Unknown span kind: `bogus`.'}
    ${'{ zog: {}, int: 5, bogus: {} }'}            | ${'Unknown span kinds: `bogus` and `zog`.'}
    ${'{ int: { color: "bogus" } }'}               | ${'Invalid color: `"bogus"` is not a standard color name'}
    ${'{ int: { color: { ansi16: "#123456" } } }'} | ${'`ansi16` must be a standard color name.'}
    ${'{ int: { color: { rgb: 1 } } }'}            | ${'`rgb` must be an RGB value'}
    ${'{ int: { color: {} } }'}                    | ${'Invalid color: no depth given.'}
    ${'{ int: { color: { "24": "red" } } }'}       | ${'Invalid color: unknown depth `24`.'}
    ${'{ int: { color: 5 } }'}                     | ${'Invalid color: a value of class `Int` is not a color.'}
    ${'{ int: { bold: 1 } }'}                      | ${'`bold` must be a `Boolean` or a `Null`.'}
    ${'{ int: { florp: 1 } }'}                     | ${'`style` has unrecognized option `florp`.'}
    ${'{ int: { bold: 1, a: 1, zz: 1 } }'}         | ${'`style` has unrecognized options `a` and `zz`.'}
    ${'{ int: 5 }'}                                | ${'`style` must be a `Record` or a `Null`.'}
  `('rejects $text', ({ text, message }) => {
    expect(() => resolve(parse(text), 'rgb')).toThrow(FlanRuntimeError);
    expect(() => resolve(parse(text), 'rgb')).toThrow(message);
  });

  test('rejects a depth which is not one', () => {
    expect(() => call('resolvePalette', [parse('{}'), parse('"rgb"')]))
      .toThrow('Argument 2 of `resolvePalette()` must be a `Symbol`; got a value of class `String`.');
    expect(() => resolve(parse('{}'), 'auto'))
      .toThrow('Argument 2 of `resolvePalette()` must be `@ansi16`, `@xterm256`, or `@rgb`; got `@auto`.');
  });
});

describe('overlayPalette()', () => {
  test.each`
    base                                               | overrides                                                    | expected
    ${'{}'}                                            | ${'{}'}                                                      | ${'{}'}
    ${'{ int: { color: "red" } }'}                     | ${'{}'}                                                      | ${'{ int: { color: "red" } }'}
    ${'{}'}                                            | ${'{ int: { color: "red" } }'}                               | ${'{ int: { color: "red" } }'}
    ${'{ int: { color: "red", bold: true } }'}         | ${'{ int: { color: "blue" } }'}                              | ${'{ int: { color: "blue", bold: true } }'}
    ${'{ int: { color: "red", bold: true } }'}         | ${'{ int: { color: null } }'}                                | ${'{ int: { bold: true } }'}
    ${'{ int: { color: "red" }, key: { dim: true } }'} | ${'{ key: null }'}                                           | ${'{ int: { color: "red" } }'}
    ${'{ int: null }'}                                 | ${'{ int: { dim: true } }'}                                  | ${'{ int: { dim: true } }'}
    ${'{ int: { background: null } }'}                 | ${'{ int: { bold: true } }'}                                 | ${'{ int: { background: null, bold: true } }'}
    ${'{ int: { color: "red" } }'}                     | ${'{ int: { color: { ansi16: "blue", rgb: "#000080" } } }'} | ${'{ int: { color: { ansi16: "blue", rgb: "#000080" } } }'}
  `('lays $overrides over $base', ({ base, overrides, expected }) => {
    expect(overlay(parse(base), parse(overrides)).equals(parse(expected)))
      .toBe(true);
  });

  test('rejects an argument which is not a palette record', () => {
    expect(() => overlay(parse('[]'), parse('{}')))
      .toThrow('Argument 1 of `overlayPalette()` must be a `Record`; got a value of class `Array`.');
    expect(() => overlay(parse('{}'), parse('{ bogus: {} }')))
      .toThrow('Argument 2 of `overlayPalette()` must be a palette record: Unknown span kind: `bogus`.');
  });

  const OVERRIDES = [
    '{ int: { color: "magenta", bold: null }, key: null }',
    '{ default: { background: "#202020" }, string: { color: { ansi16: "cyan", rgb: "#00a0a0" } } }',
    '{ boolean: { dim: true, color: null }, border: { background: "xterm240" } }'
  ];

  // Laying over and then resolving for a depth is what `fvi` does in the
  // other order: resolving each, then `Palette#withOverrides()`.
  for (const mode of MODES) {
    for (const depth of DepthColor.DEPTHS) {
      test.each(OVERRIDES)(`commutes with resolving, ${mode} at ${depth}: %s`, (text) => {
        const base      = DefaultPalette.recordForMode(mode);
        const overrides = parse(text);
        const viaRecord =
          Palette.fromValue(resolve(overlay(base, overrides), depth));
        const viaFvi    = Palette.fromValue(resolve(base, depth))
          .withOverrides(Palette.fromValue(resolve(overrides, depth)));

        expect(viaRecord.toValue().equals(viaFvi.toValue())).toBe(true);
      });
    }
  }
});
