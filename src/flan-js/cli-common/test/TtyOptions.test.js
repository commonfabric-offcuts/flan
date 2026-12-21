import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Flan } from '@this/flan';
import { PrintFormat } from '@this/std-print';
import { AnsiRenderer, Color, DefaultPalette, Palette } from '@this/std-tty';

import { PaletteOverride } from '#x/PaletteOverride';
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
 * Gets a default palette, resolved for a depth as `TtyOptions` resolves it.
 *
 * @param {string} mode The color mode.
 * @param {string} depth The depth.
 * @returns {*} The palette.
 */
const defaultPaletteFor = (mode, depth) =>
  PaletteOverride.paletteOf(DefaultPalette.recordForMode(mode), depth);

describe('TtyOptions', () => {
  test('has defaults, which detect everything', () => {
    const options = new TtyOptions();

    expect(options.color).toBe('auto');
    expect(options.colorMode).toBe('auto');
    expect(options.width).toBeNull();
    expect(options.paletteOverrides).toBeNull();
    expect(TtyOptions.DEFAULT.color).toBe('auto');
    expect(TtyOptions.NONE.color).toBe('none');
    expect(TtyOptions.NONE.width).toBe(Infinity);
    expect(options.notTerminal).toBe(false);
    expect(TtyOptions.NONE.notTerminal).toBe(true);
    expect(TtyOptions.COLORS)
      .toStrictEqual(['auto', 'none', 'ansi16', 'xterm256', 'rgb']);
  });

  test('checks constructor arguments', () => {
    expect(() => new TtyOptions({ color: 'on' })).toThrow(FlanArgError);
    expect(() => new TtyOptions({ color: 'off' }))
      .toThrow(FlanArgError);
    expect(() => new TtyOptions({ colorMode: 'dim' }))
      .toThrow(FlanArgError);
    expect(() => new TtyOptions({ width: 49 })).toThrow(FlanArgError);
    expect(() => new TtyOptions({ width: 80.5 }))
      .toThrow(FlanArgError);
    expect(() => new TtyOptions({ paletteOverrides: {} }))
      .toThrow(FlanArgError);
    expect(() => new TtyOptions({ notTerminal: 1 }))
      .toThrow(FlanArgError);
    expect(new TtyOptions({ width: 50 }).width).toBe(50);
    expect(new TtyOptions({ width: Infinity }).width).toBe(Infinity);
  });

  describe('isTerminal()', () => {
    test('is whether the output is a terminal, whatever the record says', () => {
      for (const options of [
        new TtyOptions(),
        new TtyOptions({ color: 'none', width: Infinity }),
        new TtyOptions({ color: 'rgb', colorMode: 'dark', width: 60 })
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
      const options = new TtyOptions({ notTerminal: true });
      const found   = {
        isTTY: true, columns: 120, env: { COLORTERM: 'truecolor' }
      };

      expect(options.depthFor(found)).toBeNull();
      expect(options.widthFor(found)).toBe(Infinity);
      expect(new TtyOptions().depthFor(found)).toBe('rgb');
      expect(new TtyOptions().widthFor(found)).toBe(120);
    });
  });

  describe('depthFor()', () => {
    test('`none` is never color', () => {
      const options = new TtyOptions({ color: 'none' });

      expect(options.depthFor(facts(true, { COLORTERM: 'truecolor' })))
        .toBeNull();
      expect(options.depthFor(facts(false))).toBeNull();
    });

    test.each(['ansi16', 'xterm256', 'rgb'])(
      'a depth (`%s`) is always color, at that depth', (depth) => {
        const options = new TtyOptions({ color: depth });

        expect(options.depthFor(facts(false))).toBe(depth);
        expect(options.depthFor(facts(true, { COLORTERM: 'truecolor' })))
          .toBe(depth);
        expect(options.depthFor(facts(true, { NO_COLOR: '1', TERM: 'dumb' })))
          .toBe(depth);
      });

    test('`auto` is color exactly on a terminal which is not `dumb`, with no `NO_COLOR`', () => {
      const options = new TtyOptions();

      expect(options.depthFor(facts(false, { COLORTERM: 'truecolor' })))
        .toBeNull();
      expect(options.depthFor(facts(true, { TERM: 'dumb' }))).toBeNull();
      expect(options.depthFor(facts(true, { NO_COLOR: '1' }))).toBeNull();
      expect(options.depthFor(facts(true, { NO_COLOR: '' }))).toBe('ansi16');
      expect(options.depthFor(facts(true))).toBe('ansi16');
    });

    test('`auto` detects the depth from the environment', () => {
      const options = new TtyOptions();

      expect(options.depthFor(facts(true, { COLORTERM: 'truecolor' })))
        .toBe('rgb');
      expect(options.depthFor(facts(true, { COLORTERM: '24bit' }))).toBe('rgb');
      expect(options.depthFor(facts(true, { TERM: 'xterm-256color' })))
        .toBe('xterm256');
      expect(options.depthFor(facts(true, { TERM: 'xterm' }))).toBe('ansi16');
    });

    test('`auto` takes the variables exactly as they are', () => {
      const options = new TtyOptions();

      expect(options.depthFor(facts(true, { COLORTERM: 'TRUECOLOR' })))
        .toBe('ansi16');
      expect(options.depthFor(facts(true, { TERM: 'screen-256color-bce' })))
        .toBe('xterm256');
      expect(options.depthFor(facts(true, { TERM: 'dumb-ish' })))
        .toBe('ansi16');
      expect(options.depthFor(facts(true, { TERM: 'xterm', NO_COLOR: '0' })))
        .toBeNull();
    });

    test('`auto` reads only `TERM`, `COLORTERM`, and `NO_COLOR`', () => {
      const options = new TtyOptions();

      expect(options.depthFor(facts(true, {
        COLORTERM: 'truecolor', HOME: '/home/x', NOT_COLOR: '1', PATH: '/bin'
      }))).toBe('rgb');
      expect(options.depthFor(facts(true, { COLORTERM: undefined })))
        .toBe('ansi16');
      expect(options.depthFor({ isTTY: true })).toBe('ansi16');
      expect(options.depthFor({ isTTY: false })).toBeNull();
    });
  });

  describe('widthFor()', () => {
    test('is the option when it gives one, whatever the output', () => {
      expect(new TtyOptions({ width: 60 }).widthFor(facts(true, {}, 200)))
        .toBe(60);
      expect(new TtyOptions({ width: 60 }).widthFor(facts(false))).toBe(60);
      expect(new TtyOptions({ width: Infinity }).widthFor(facts(true, {}, 80)))
        .toBe(Infinity);
    });

    test('is a terminal\'s column count, clamped, or 80 with none reported', () => {
      const options = new TtyOptions();

      expect(options.widthFor(facts(true, {}, 120))).toBe(120);
      expect(options.widthFor(facts(true, {}, 20))).toBe(50);
      expect(options.widthFor(facts(true, {}, 50000))).toBe(10000);
      expect(options.widthFor(facts(true, {}, null))).toBe(80);
      expect(options.widthFor(facts(true, {}, 0))).toBe(80);
    });

    test('is no limit off a terminal', () => {
      expect(new TtyOptions().widthFor(facts(false, {}, 120))).toBe(Infinity);
    });

    test('takes a column count which is not a positive integer as none', () => {
      const options = new TtyOptions();

      expect(options.widthFor(facts(true, {}, -5))).toBe(80);
      expect(options.widthFor(facts(true, {}, 120.5))).toBe(80);
    });

    test('clamps to the renderer\'s range, and defaults to its default', () => {
      // The policy is in Flan, with its own constants: they must be the
      // renderer's.
      const options = new TtyOptions();

      expect(options.widthFor(facts(true, {}, 1)))
        .toBe(AnsiRenderer.MIN_WIDTH);
      expect(options.widthFor(facts(true, {}, 2 ** 40)))
        .toBe(AnsiRenderer.MAX_WIDTH);
      expect(options.widthFor(facts(true, {}, null)))
        .toBe(AnsiRenderer.DEFAULT_WIDTH);
    });

    test('does not depend on color', () => {
      const env = { NO_COLOR: '1', TERM: 'dumb' };

      for (const color of TtyOptions.COLORS) {
        expect(new TtyOptions({ color }).widthFor(facts(true, env, 77)))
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
      const options = new TtyOptions({ notTerminal });

      expect(options.incrementalWritesFor(mode, { isTTY })).toBe(incremental);
    });

    test('checks the mode', () => {
      const options = new TtyOptions();

      expect(() => options.incrementalWritesFor('always', { isTTY: true }))
        .toThrow(FlanArgError);
    });
  });

  describe('printOptions()', () => {
    test('gives the format, the layout, the prefix, and the width', () => {
      const options = new TtyOptions();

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
      expect(resolved(new TtyOptions(), 'fvj1', facts(false)))
        .toBe('{format:@fvj1,width:@none}');
    });

    test('gives a terminal\'s width with or without color', () => {
      const plain = new TtyOptions({ color: 'none' });

      expect(resolved(plain, 'fval1:compact', facts(true, {}, 72))).toBe(
        '{format:@fval1,layout:@compact,width:72}');
      expect(resolved(new TtyOptions(), 'fval1:compact',
        facts(true, { NO_COLOR: '1' }, 72))).toBe(
        '{format:@fval1,layout:@compact,width:72}');
    });

    test('gives, for color, the whole palette of the mode, resolved for the depth', () => {
      const light = new TtyOptions({ color: 'rgb', colorMode: 'light' })
        .printOptions(WriteFormat.DEFAULT, facts(false));
      const dark  = new TtyOptions({ color: 'ansi16', colorMode: 'dark' })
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
      const overrides = PaletteOverride.fromValue(Fval1Parser.parseOne(
        '{ string: { color: { ansi16: "red", rgb: "#ee4444" } }, '
        + 'rightMargin: { background: "xterm28" } }'));
      const record  = new TtyOptions({
        color: depth, colorMode: 'dark', paletteOverrides: overrides
      }).printOptions(WriteFormat.DEFAULT, facts(false));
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
      const overrides = PaletteOverride.fromValue(Fval1Parser.parseOne(
        '{ light: { string: null, key: { color: "blue" } }, '
        + 'dark: { int: { bold: true } } }'));
      const options = new TtyOptions({
        color: 'ansi16', colorMode: 'light', paletteOverrides: overrides
      });
      const palette = member(
        options.printOptions(WriteFormat.DEFAULT, facts(false)), 'palette');
      const base    = defaultPaletteFor('light', 'ansi16');
      const want    = base.withOverrides(
        /** @type {Palette} */ (overrides.forMode('light', 'ansi16')));

      expect(palette.equals(want.toValue())).toBe(true);
      expect(member(palette, 'string')).toBeNull();
      expect(palette.equals(base.toValue())).toBe(false);
    });

    test('judges mode `auto` by the terminal\'s background, asked for only when coloring a terminal', () => {
      let   asked   = 0;
      const options = new TtyOptions({ color: 'ansi16' });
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
      new TtyOptions({ color: 'none' })
        .printOptions(WriteFormat.DEFAULT, asking(true, null));
      new TtyOptions({ color: 'ansi16', colorMode: 'dark' })
        .printOptions(WriteFormat.DEFAULT, asking(true, null));
      TtyOptions.NONE.printOptions(WriteFormat.DEFAULT, asking(true, null));
      expect(asked).toBe(5);
    });

    test('refuses a border with no width to draw it at', () => {
      const overrides = PaletteOverride.fromValue(
        Fval1Parser.parseOne('{ border: {} }'));
      const options   =
        new TtyOptions({ color: 'ansi16', paletteOverrides: overrides });

      expect(() => options.printOptions(WriteFormat.DEFAULT, facts(false)))
        .toThrow(new FlanRuntimeError(
          'Cannot use a `border` palette entry without a tty option '
          + '`width` of a number of columns when the output is not a '
          + 'terminal.'));
      expect(member(
        options.printOptions(WriteFormat.DEFAULT, facts(true, {}, 80)),
        'width').value).toBe(80n);

      // Without color the palette is not used, so neither is its border.
      const plain = new TtyOptions({ color: 'none', paletteOverrides: overrides });

      expect(resolved(plain, 'fvj1', facts(false)))
        .toBe('{format:@fvj1,width:@none}');
    });

    test('checks its argument', () => {
      // @ts-expect-error: a string for a `WriteFormat`, on purpose
      expect(() => new TtyOptions().printOptions('fval1', facts(false)))
        .toThrow(FlanArgError);
    });
  });

  describe('fromValue()', () => {
    test('reads each option', () => {
      const options = fromText(
        '{ color: @xterm256, colorMode: @dark, width: 120, '
        + 'paletteOverrides: { int: { bold: true } } }');

      expect(options.color).toBe('xterm256');
      expect(options.colorMode).toBe('dark');
      expect(options.width).toBe(120);
      expect(options.paletteOverrides?.hasForMode('light', 'int')).toBe(true);
    });

    test('reads the detecting and the "none" values', () => {
      expect(fromText('{ color: @auto, colorMode: @auto, width: @auto }'))
        .toStrictEqual(new TtyOptions());
      expect(fromText('{ color: @none, width: @none }').width).toBe(Infinity);
      expect(fromText('{}').width).toBeNull();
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
        expect(fromText(`{ paletteOverrides: ${overrides} }`).width).toBeNull();
        expect(fromText(`{ width: 60, paletteOverrides: ${overrides} }`).width)
          .toBe(60);
      }

      expect(fromText('{ width: @none, paletteOverrides: { border: null } }')
        .width).toBe(Infinity);
    });
  });
});
