import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgError } from '@this/error';
import { SpanKind } from '@this/output';
import { Color, DepthColor, Palette } from '@this/std-tty';

const parse = (text) => Fval1Parser.parseOne(text);

/**
 * Gets what a color is at each depth: its name, its index, and its RGB
 * value.
 *
 * @param {DepthColor} color The color.
 * @returns {{ name: ?string, index: ?number, rgb: ?string }} The three.
 */
const at = (color) => ({
  name:  color.atDepth('ansi16').name,
  index: color.atDepth('xterm256').index,
  rgb:   color.atDepth('rgb').rgb
});

describe('DepthColor', () => {
  test('names the three depths', () => {
    expect(DepthColor.DEPTHS).toStrictEqual(['ansi16', 'xterm256', 'rgb']);
    expect(DepthColor.DEPTH_ANSI16).toBe('ansi16');
    expect(DepthColor.DEPTH_XTERM256).toBe('xterm256');
    expect(DepthColor.DEPTH_RGB).toBe('rgb');
  });

  test('yields one color at each depth, in that depth\'s form', () => {
    const color = new DepthColor({ name: 'green' });

    expect(color.atDepth('ansi16')).toStrictEqual(Color.GREEN);
    expect(color.atDepth('ansi16').form).toBe('ansi16');
    expect(color.atDepth('xterm256').form).toBe('xterm256');
    expect(color.atDepth('rgb').form).toBe('rgb');
    expect(() => color.atDepth('24')).toThrow(FabrivalArgError);
  });

  test('knows the sixteen standard colors at their xterm values', () => {
    expect(at(new DepthColor({ name: 'green' })))
      .toStrictEqual({ name: 'green', index: 2, rgb: '00cd00' });
    expect(at(new DepthColor({ name: 'brightBlack' })))
      .toStrictEqual({ name: 'brightBlack', index: 8, rgb: '7f7f7f' });
    expect(at(new DepthColor({ name: 'brightWhite' })))
      .toStrictEqual({ name: 'brightWhite', index: 15, rgb: 'ffffff' });
    expect(at(new DepthColor({ name: 'blue' })))
      .toStrictEqual({ name: 'blue', index: 4, rgb: '0000ee' });
  });

  test('derives from an index: xterm RGB upward, nearest name downward', () => {
    expect(at(new DepthColor({ index: 16 })))
      .toStrictEqual({ name: 'black', index: 16, rgb: '000000' });
    expect(at(new DepthColor({ index: 196 })))
      .toStrictEqual({ name: 'brightRed', index: 196, rgb: 'ff0000' });
    expect(at(new DepthColor({ index: 200 })))
      .toStrictEqual({ name: 'brightMagenta', index: 200, rgb: 'ff00d7' });
    expect(at(new DepthColor({ index: 232 })).rgb).toBe('080808');
    expect(at(new DepthColor({ index: 255 })))
      .toStrictEqual({ name: 'white', index: 255, rgb: 'eeeeee' });
    expect(at(new DepthColor({ index: 3 })).name).toBe('yellow');
  });

  test('derives from RGB: nearest cube or ramp index, nearest name', () => {
    expect(at(new DepthColor({ rgb: 'A6E22E' })))
      .toStrictEqual({ name: 'yellow', index: 148, rgb: 'a6e22e' });
    expect(at(new DepthColor({ rgb: '000000' })).index).toBe(16);
    expect(at(new DepthColor({ rgb: '808080' })))
      .toStrictEqual({ name: 'brightBlack', index: 244, rgb: '808080' });
  });

  test('breaks a tie toward the lowest index', () => {
    // Blue 115 is exactly between cube levels 95 and 135, so indices 17 and
    // 18 are equidistant, and 17 wins.
    expect(at(new DepthColor({ rgb: '000073' })).index).toBe(17);
  });

  test('keeps what is given and derives only the rest', () => {
    expect(at(new DepthColor({ name: 'red', rgb: '00cd00' })))
      .toStrictEqual({ name: 'red', index: 40, rgb: '00cd00' });
    expect(at(new DepthColor({ name: 'red', index: 200 })).rgb)
      .toBe('ff00d7');
    expect(at(new DepthColor({ name: 'black', index: 200, rgb: 'ffffff' })))
      .toStrictEqual({ name: 'black', index: 200, rgb: 'ffffff' });
  });

  test('throws an argument error for malformed parts', () => {
    expect(() => new DepthColor({})).toThrow('Invalid color: no depth given.');
    expect(() => new DepthColor({ name: 'florp' }))
      .toThrow('Unknown color name: `florp`.');
    expect(() => new DepthColor({ index: 256 })).toThrow(FabrivalArgError);
    expect(() => new DepthColor({ index: 1.5 })).toThrow(FabrivalArgError);
    expect(() => new DepthColor({ rgb: 'abc' })).toThrow(FabrivalArgError);
    expect(() => new DepthColor({ rgb: 'gggggg' }))
      .toThrow(FabrivalArgError);
  });

  test('reads each value form', () => {
    const read = (text) => at(DepthColor.fromValue(parse(text)));

    expect(read('"green"')).toStrictEqual(at(new DepthColor({ name: 'green' })));
    expect(read('"xterm200"').index).toBe(200);
    expect(read('"xterm0"').index).toBe(0);
    expect(read('"xterm255"').index).toBe(255);
    expect(read('"#a6e22e"').index).toBe(148);
    expect(read('"#A6E22E"').rgb).toBe('a6e22e');
    expect(read('"#fff"').rgb).toBe('ffffff');
    expect(read('"#AbC"').rgb).toBe('aabbcc');
    expect(read('{ ansi16: "red", xterm256: "xterm9", rgb: "#123456" }'))
      .toStrictEqual({ name: 'red', index: 9, rgb: '123456' });
    expect(read('{ rgb: "#00cd00" }').name).toBe('green');
    expect(read('{ rgb: "#0c0" }').name).toBe('green');
  });

  test('throws an argument error for a value which is not a color, by message', () => {
    const bad = (text, message) => {
      expect(() => DepthColor.fromValue(parse(text))).toThrow(message);
    };

    bad('"florp"', 'Invalid color: `"florp"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"xterm256"', 'Invalid color: `"xterm256"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('28', 'Invalid color: a value of type `int` is not a color.');
    bad('1.5', 'Invalid color: a value of type `float` is not a color.');
    bad('{}', 'Invalid color: no depth given.');
    bad('{ ansi16: 1 }', 'Invalid color: `ansi16` must be a standard color name.');
    bad('{ ansi16: "xterm1" }', 'Invalid color: `ansi16` must be a standard color name.');
    bad('{ xterm256: "red" }', 'Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`.');
    bad('{ xterm256: 9 }', 'Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`.');
    bad('{ rgb: 1 }', 'Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits).');
    bad('{ rgb: "00cd00" }', 'Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits).');
    bad('{ "24": "red" }', 'Invalid color: unknown depth `24`.');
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
      depth         | key          | string        | background
      ${'ansi16'}   | ${'red'}     | ${'green'}    | ${'brightWhite'}
      ${'xterm256'} | ${'xterm203'} | ${'xterm2'}  | ${'xterm231'}
      ${'rgb'}      | ${'#ee4444'} | ${'#00cd00'}  | ${'#ffffff'}
    `('makes each color the one it is at $depth', ({ depth, key, string, background }) => {
      const resolved = /** @type {*} */ (
        DepthColor.resolvePalette(record, depth));
      const style    = (kind) => resolved.getElseNull(kind);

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

    test('passes on what is not its to judge, and refuses a bad color or depth', () => {
      expect(DepthColor.resolvePalette(parse('1'), 'rgb').value).toBe(1n);
      expect(/** @type {*} */ (
        DepthColor.resolvePalette(parse('{ key: 1, florp: { zorch: 2 } }'), 'rgb'))
        .getElseNull('florp').getElseNull('zorch').value).toBe(2n);
      expect(() => DepthColor.resolvePalette(parse('{ key: { color: "florp" } }'), 'rgb'))
        .toThrow('Invalid color: `"florp"` is not a standard color name');
      expect(() => DepthColor.resolvePalette(parse('{ key: { color: { rgb: 1 } } }'), 'rgb'))
        .toThrow('Invalid color: `rgb` must be an RGB value');
      expect(() => DepthColor.resolvePalette(record, 'auto'))
        .toThrow(FabrivalArgError);
    });
  });
});
