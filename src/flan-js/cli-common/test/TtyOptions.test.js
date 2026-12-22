import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricSymbol } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Flan } from '@this/flan';
import { SystemFlan } from '@this/flan-system';
import { PrintFormat } from '@this/std-print';
import { AnsiRenderer, Color, DefaultPalette, Palette } from '@this/std-tty';

import { TtyOptions } from '#x/TtyOptions';
import { WriteFormat } from '#x/WriteFormat';

/**
 * Makes the facts about an output.
 *
 * @param {boolean} isTTY Whether it is a terminal.
 * @param {object} [env] The environment variables.
 * @param {?number} [columns] The column count it reports.
 * @returns {{ isTTY: boolean, env: object, columns: ?number,
 *   queryBackground: () => null }} The facts.
 */
const facts = (isTTY, env = {}, columns = null) => ({
  isTTY, env, columns, queryBackground: () => null
});

/**
 * Gets a member of a record value which has it.
 *
 * @param {*} record The record.
 * @param {string} key The key.
 * @returns {*} The member.
 */
const member = (record, key) => record.getElseNull(key);

const fromText = (text) => TtyOptions.fromValue(Fval1Parser.parseOne(text));

/**
 * Resolves options to the text of the `printValue()` options record.
 *
 * @param {TtyOptions} options The options.
 * @param {string} writeFormat The `--write-format` value.
 * @param {object} theFacts The facts.
 * @returns {string} The record, as compact FVAL1.
 */
function resolved(options, writeFormat, theFacts) {
  return Fval1Stringifier.stringify(
    options.printOptions(WriteFormat.parse(writeFormat), theFacts),
    Fval1Stringifier.COMPACT);
}

beforeAll(async () => {
  await Flan.init();
});

/**
 * Resolves a palette record for a depth, as `core:tty`'s `resolvePalette()`
 * does.
 *
 * @param {*} record The record.
 * @param {string} depth The depth.
 * @returns {Palette} The palette.
 */
const resolve = (record, depth) => {
  const func = /** @type {*} */ (
    SystemFlan.coreSource('tty').getElseNull('resolvePalette'));

  return Palette.fromValue(func.call([record, new FabricSymbol(depth)]));
};

/**
 * Gets a default palette, resolved for a depth.
 *
 * @param {string} mode The color mode.
 * @param {string} depth The depth.
 * @returns {Palette} The palette.
 */
const defaultPaletteFor = (mode, depth) =>
  resolve(DefaultPalette.recordForMode(mode), depth);

describe('TtyOptions', () => {
  test('checks its constructor\'s argument', () => {
    // @ts-expect-error: not a `FabricRecord`, on purpose
    expect(() => new TtyOptions({ color: 'rgb' })).toThrow(FlanArgError);
  });

  describe('isTerminal()', () => {
    test('is whether the output is a terminal, whatever the record says', () => {
      for (const options of [
        TtyOptions.DEFAULT,
        fromText('{ color: @none, width: @none }'),
        fromText('{ color: @rgb, colorMode: @dark, width: 60 }')
      ]) {
        expect(options.isTerminal({ isTTY: true })).toBe(true);
        expect(options.isTerminal({ isTTY: false })).toBe(false);
      }
    });

    test('is `false` with `notTerminal`, which is what `--tty=none` gives', () => {
      expect(TtyOptions.NONE.isTerminal({ isTTY: true })).toBe(false);
      expect(TtyOptions.NONE.isTerminal({ isTTY: false })).toBe(false);
    });

    test('is what the detection goes by', () => {
      const found = {
        isTTY: true, columns: 120, env: { COLORTERM: 'truecolor' },
        queryBackground: () => null
      };

      expect(TtyOptions.NONE.paletteFor(found)).toBeNull();
      expect(TtyOptions.NONE.widthFor(found)).toBe(Infinity);
      expect(TtyOptions.DEFAULT.paletteFor(found)
        ?.toValue().equals(defaultPaletteFor('light', 'rgb').toValue()))
        .toBe(true);
      expect(TtyOptions.DEFAULT.widthFor(found)).toBe(120);
    });
  });

  describe('widthFor()', () => {
    test('is the option when it gives one, whatever the output', () => {
      expect(fromText('{ width: 60 }').widthFor(facts(true, {}, 200)))
        .toBe(60);
      expect(fromText('{ width: 60 }').widthFor(facts(false))).toBe(60);
      expect(fromText('{ width: @none }').widthFor(facts(true, {}, 80)))
        .toBe(Infinity);
    });

    test('is a terminal\'s column count, clamped, or 80 with none reported', () => {
      const options = TtyOptions.DEFAULT;

      expect(options.widthFor(facts(true, {}, 120))).toBe(120);
      expect(options.widthFor(facts(true, {}, 20))).toBe(50);
      expect(options.widthFor(facts(true, {}, 50000))).toBe(10000);
      expect(options.widthFor(facts(true, {}, null))).toBe(80);
      expect(options.widthFor(facts(true, {}, 0))).toBe(80);
    });

    test('is no limit off a terminal', () => {
      expect(TtyOptions.DEFAULT.widthFor(facts(false, {}, 120))).toBe(Infinity);
    });

    test('takes a column count which is not a positive integer as none', () => {
      const options = TtyOptions.DEFAULT;

      expect(options.widthFor(facts(true, {}, -5))).toBe(80);
      expect(options.widthFor(facts(true, {}, 120.5))).toBe(80);
    });

    test('clamps to the renderer\'s range, and defaults to its default', () => {
      // The policy is in Flan, with its own constants: they must be the
      // renderer's.
      const options = TtyOptions.DEFAULT;

      expect(options.widthFor(facts(true, {}, 1)))
        .toBe(AnsiRenderer.MIN_WIDTH);
      expect(options.widthFor(facts(true, {}, 2 ** 40)))
        .toBe(AnsiRenderer.MAX_WIDTH);
      expect(options.widthFor(facts(true, {}, null)))
        .toBe(AnsiRenderer.DEFAULT_WIDTH);
    });

    test('does not depend on color', () => {
      const env = { NO_COLOR: '1', TERM: 'dumb' };

      for (const color of ['auto', 'none', 'rgb']) {
        expect(fromText(`{ color: @${color} }`).widthFor(facts(true, env, 77)))
          .toBe(77);
      }
    });
  });

  describe('incrementalWritesFor()', () => {
    test.each`
      mode      | isTTY    | notTerminal | incremental
      ${'on'}   | ${true}  | ${false}    | ${true}
      ${'on'}   | ${false} | ${false}    | ${true}
      ${'on'}   | ${true}  | ${true}     | ${true}
      ${'off'}  | ${true}  | ${false}    | ${false}
      ${'off'}  | ${false} | ${false}    | ${false}
      ${'auto'} | ${true}  | ${false}    | ${true}
      ${'auto'} | ${false} | ${false}    | ${false}
      ${'auto'} | ${true}  | ${true}     | ${false}
    `('decides `$mode` on a terminal $isTTY, `notTerminal` $notTerminal: $incremental', ({ mode, isTTY, notTerminal, incremental }) => {
      const options = notTerminal ? TtyOptions.NONE : TtyOptions.DEFAULT;

      expect(options.incrementalWritesFor(mode, { isTTY })).toBe(incremental);
    });

    test('checks the mode', () => {
      const options = TtyOptions.DEFAULT;

      expect(() => options.incrementalWritesFor('always', { isTTY: true }))
        .toThrow(FlanArgError);
    });
  });

  describe('printOptions()', () => {
    test('gives the format, the layout, the prefix, and the width', () => {
      const options = TtyOptions.DEFAULT;

      expect(resolved(options, 'fval1', facts(false))).toBe(
        '{format:@fval1,layout:@indented,width:@none}');
      expect(resolved(options, 'fval1:compact,prefixed', facts(false))).toBe(
        '{format:@fval1,layout:@compact,prefixed:true,width:@none}');
      expect(resolved(options, 'jsonc:prefixed', facts(false))).toBe(
        '{format:@jsonc,layout:@indented,prefixed:true,width:@none}');
      expect(resolved(options, 'debug:compact', facts(false))).toBe(
        '{format:@debug,layout:@compact,width:@none}');
    });

    test('gives no layout for `fvj1`', () => {
      expect(resolved(TtyOptions.DEFAULT, 'fvj1', facts(false)))
        .toBe('{format:@fvj1,width:@none}');
    });

    test('gives a terminal\'s width with or without color', () => {
      const plain = fromText('{ color: @none }');

      expect(resolved(plain, 'fval1:compact', facts(true, {}, 72))).toBe(
        '{format:@fval1,layout:@compact,width:72}');
      expect(resolved(TtyOptions.DEFAULT, 'fval1:compact',
        facts(true, { NO_COLOR: '1' }, 72))).toBe(
        '{format:@fval1,layout:@compact,width:72}');
    });

    test('gives, for color, the whole palette of the mode, resolved for the depth', () => {
      const light = fromText('{ color: @rgb, colorMode: @light }')
        .printOptions(WriteFormat.DEFAULT, facts(false));
      const dark  = fromText('{ color: @ansi16, colorMode: @dark }')
        .printOptions(WriteFormat.DEFAULT, facts(false));

      expect(member(light, 'color')).toBeNull();
      expect(member(dark, 'color')).toBeNull();
      expect(member(light, 'palette')
        .equals(defaultPaletteFor('light', 'rgb').toValue())).toBe(true);
      expect(member(dark, 'palette')
        .equals(defaultPaletteFor('dark', 'ansi16').toValue())).toBe(true);
      expect(Palette.fromValue(member(light, 'palette')).toValue()
        .equals(member(light, 'palette'))).toBe(true);
    });

    test.each(['ansi16', 'xterm256', 'rgb'])('gives a palette whose every color is one color, of the form of depth %s', (depth) => {
      const record  = fromText(
        `{ color: @${depth}, colorMode: @dark, paletteOverrides: { `
        + 'string: { color: { ansi16: "red", rgb: "#ee4444" } }, '
        + 'rightMargin: { background: "xterm28" } } }').printOptions(WriteFormat.DEFAULT, facts(false));
      const palette = member(record, 'palette');
      const colors  = [];

      for (const [kind_unused, style] of palette.entries()) {
        for (const key of ['color', 'background']) {
          const color = style.getElseNull(key);

          if (color !== null) {
            colors.push(color);
          }
        }
      }

      expect(colors.length).toBeGreaterThan(10);
      expect(colors.every((color) => color.typeName === 'string')).toBe(true);
      expect(colors.every((color) => Color.fromValue(color).form === depth))
        .toBe(true);
      // And it is the record a program gives `printValue()`.
      expect(PrintFormat.fromOptions(record, null, 'print').style?.palette.equals(palette))
        .toBe(true);
    });

    test('lays the overrides of the mode over its default palette', () => {
      const options = fromText('{ color: @ansi16, colorMode: @light, '
        + 'paletteOverrides: { light: { string: null, key: { color: "blue" } '
        + '}, dark: { int: { bold: true } } } }');
      const palette = member(
        options.printOptions(WriteFormat.DEFAULT, facts(false)), 'palette');
      const base    = defaultPaletteFor('light', 'ansi16');
      const want    = base.withOverrides(Palette.fromValue(
        Fval1Parser.parseOne('{ string: null, key: { color: "blue" } }')));

      expect(palette.equals(want.toValue())).toBe(true);
      expect(member(palette, 'string')).toBeNull();
      expect(palette.equals(base.toValue())).toBe(false);
    });

    test('judges mode `auto` by the terminal\'s background, asked for only when coloring a terminal', () => {
      let   asked   = 0;
      const options = fromText('{ color: @ansi16 }');
      const asking  = (isTTY, answer) => ({
        isTTY, env: {}, columns: 80, queryBackground: () => {
          asked++;
          return answer;
        }
      });
      const paletteOf = (theFacts) => {
        return member(
          options.printOptions(WriteFormat.DEFAULT, theFacts), 'palette');
      };

      expect(paletteOf(asking(true, { r: 0, g: 0, b: 0 }))
        .equals(defaultPaletteFor('dark', 'ansi16').toValue())).toBe(true);
      expect(paletteOf(asking(true, { r: 255, g: 255, b: 255 }))
        .equals(defaultPaletteFor('light', 'ansi16').toValue())).toBe(true);
      expect(paletteOf(asking(true, null))
        .equals(defaultPaletteFor('light', 'ansi16').toValue())).toBe(true);
      expect(asked).toBe(3);

      // Judged by luma: light at 128 and above.
      expect(paletteOf(asking(true, { r: 128, g: 128, b: 128 }))
        .equals(defaultPaletteFor('light', 'ansi16').toValue())).toBe(true);
      expect(paletteOf(asking(true, { r: 127, g: 127, b: 127 }))
        .equals(defaultPaletteFor('dark', 'ansi16').toValue())).toBe(true);
      expect(asked).toBe(5);

      // Not a terminal: nothing to ask. And no color: no palette to pick.
      expect(paletteOf(asking(false, { r: 0, g: 0, b: 0 }))
        .equals(defaultPaletteFor('light', 'ansi16').toValue())).toBe(true);
      fromText('{ color: @none }')
        .printOptions(WriteFormat.DEFAULT, asking(true, null));
      fromText('{ color: @ansi16, colorMode: @dark }')
        .printOptions(WriteFormat.DEFAULT, asking(true, null));
      TtyOptions.NONE.printOptions(WriteFormat.DEFAULT, asking(true, null));
      expect(asked).toBe(5);
    });

    test('refuses a border with no width to draw it at', () => {
      const options = fromText(
        '{ color: @ansi16, paletteOverrides: { border: {} } }');

      expect(() => options.printOptions(WriteFormat.DEFAULT, facts(false)))
        .toThrow(new FlanRuntimeError(
          'Cannot use a `border` palette entry without a tty option '
          + '`width` of a number of columns when the output is not a '
          + 'terminal.'));
      expect(member(
        options.printOptions(WriteFormat.DEFAULT, facts(true, {}, 80)),
        'width').value).toBe(80n);

      // Without color the palette is not used, so neither is its border.
      const plain = fromText(
        '{ color: @none, paletteOverrides: { border: {} } }');

      expect(resolved(plain, 'fvj1', facts(false)))
        .toBe('{format:@fvj1,width:@none}');
    });

    test('checks its argument', () => {
      // @ts-expect-error: a string for a `WriteFormat`, on purpose
      expect(() => TtyOptions.DEFAULT.printOptions('fval1', facts(false)))
        .toThrow(FlanArgError);
    });
  });

  describe('fromValue()', () => {
    test('reads each option', () => {
      const options = fromText(
        '{ color: @xterm256, colorMode: @dark, width: 120, '
        + 'paletteOverrides: { int: { color: "red" } } }');
      const palette = options.paletteFor(facts(false));

      expect(options.widthFor(facts(false))).toBe(120);
      expect(palette?.toValue().equals(defaultPaletteFor('dark', 'xterm256')
        .withOverrides(resolve(
          Fval1Parser.parseOne('{ int: { color: "red" } }'), 'xterm256'))
        .toValue())).toBe(true);
    });

    test.each`
      text                              | message
      ${'[]'}                           | ${'The tty options must be a `Record`; got a value of class `Array`.'}
      ${'{ depth: @rgb }'}              | ${'Unknown tty option: `depth`.'}
      ${'{ color: true }'}              | ${'The tty option `color` must be a `Symbol`; got a value of class `Boolean`.'}
      ${'{ color: @on }'}               | ${'Unknown tty color: `on`.'}
      ${'{ colorMode: @none }'}         | ${'Unknown tty color mode: `none`.'}
      ${'{ width: 49 }'}                | ${'The tty option `width` must be an integer from 50 through 10000, `@none`, or `@auto`; got 49.'}
      ${'{ width: 10001 }'}             | ${'The tty option `width` must be an integer from 50 through 10000, `@none`, or `@auto`; got 10001.'}
      ${'{ width: 9007199254740993 }'}  | ${'The tty option `width` must be an integer from 50 through 10000, `@none`, or `@auto`; got 9007199254740993.'}
      ${'{ width: -1' + '0'.repeat(400) + ' }'} | ${'The tty option `width` must be an integer from 50 through 10000, `@none`, or `@auto`; got -1' + '0'.repeat(400) + '.'}
      ${'{ width: @wide }'}             | ${'Unknown tty width: `wide`.'}
      ${'{ width: null }'}              | ${'The tty option `width` must be an `Int` or a `Symbol`; got a value of class `Null`.'}
      ${'{ paletteOverrides: 1 }'}      | ${'The tty option `paletteOverrides` must be a `Record`; got a value of class `Int`.'}
      ${'{ paletteOverrides: { light: {}, int: {} } }'} | ${'The tty option `paletteOverrides` must be a palette record or a per-mode record: A per-mode palette record may only have the keys `light` and `dark`; got `int`.'}
    `('refuses $text', ({ text, message }) => {
      expect(() => fromText(text)).toThrow(new FlanRuntimeError(message));
    });

    test('refuses a `border` override beside `width: @none`, in either mode', () => {
      const message = 'Cannot use a `border` palette entry without a tty '
        + 'option `width` of a number of columns or `@auto`.';

      for (const overrides of ['{ border: {} }', '{ dark: { border: {} } }',
        '{ light: { border: { background: "red" } } }']) {
        expect(() => fromText(
          `{ color: @none, width: @none, paletteOverrides: ${overrides} }`))
          .toThrow(new FlanRuntimeError(message));
        expect(() => fromText(`{ paletteOverrides: ${overrides} }`))
          .not.toThrow();
        expect(() => fromText(
          `{ width: 60, paletteOverrides: ${overrides} }`)).not.toThrow();
      }

      expect(() => fromText(
        '{ width: @none, paletteOverrides: { border: null } }')).not.toThrow();
    });
  });
});
