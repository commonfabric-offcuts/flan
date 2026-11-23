import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgumentError } from '@this/error';
import { Color } from '@this/std-tty';

const parse = (text) => Fval1Parser.parseOne(text);

describe('Color', () => {
  test('has the sixteen standard colors, each in the name form', () => {
    expect(Color.NAMES.length).toBe(16);
    expect(Color.GREEN.name).toBe('green');
    expect(Color.GREEN.form).toBe('ansi16');
    expect(Color.GREEN.index).toBeNull();
    expect(Color.GREEN.rgb).toBeNull();
    expect(Color.BRIGHT_WHITE.name).toBe('brightWhite');
    expect([Color.FORM_ANSI16, Color.FORM_XTERM256, Color.FORM_RGB])
      .toStrictEqual(['ansi16', 'xterm256', 'rgb']);
  });

  test('is exactly one form, and derives nothing', () => {
    const indexed = new Color({ index: 196 });
    const rgb     = new Color({ rgb: 'A6E22E' });

    expect(indexed.form).toBe('xterm256');
    expect(indexed.index).toBe(196);
    expect(indexed.name).toBeNull();
    expect(indexed.rgb).toBeNull();
    expect(rgb.form).toBe('rgb');
    expect(rgb.rgb).toBe('a6e22e');
    expect(rgb.name).toBeNull();
    expect(rgb.index).toBeNull();
  });

  test.each`
    parts                 | foreground          | background
    ${{ name: 'black' }}  | ${[30]}             | ${[40]}
    ${{ name: 'green' }}  | ${[32]}             | ${[42]}
    ${{ name: 'white' }}  | ${[37]}             | ${[47]}
    ${{ name: 'brightBlack' }} | ${[90]}        | ${[100]}
    ${{ name: 'brightCyan' }}  | ${[96]}        | ${[106]}
    ${{ name: 'brightWhite' }} | ${[97]}        | ${[107]}
    ${{ index: 0 }}       | ${[38, 5, 0]}       | ${[48, 5, 0]}
    ${{ index: 2 }}       | ${[38, 5, 2]}       | ${[48, 5, 2]}
    ${{ index: 255 }}     | ${[38, 5, 255]}     | ${[48, 5, 255]}
    ${{ rgb: '00cd00' }}  | ${[38, 2, 0, 205, 0]} | ${[48, 2, 0, 205, 0]}
    ${{ rgb: 'A6E22E' }}  | ${[38, 2, 166, 226, 46]} | ${[48, 2, 166, 226, 46]}
  `('writes $parts in its own form', ({ parts, foreground, background }) => {
    const color = new Color(parts);

    expect(color.sgrParams(true)).toStrictEqual(foreground);
    expect(color.sgrParams(false)).toStrictEqual(background);
  });

  test('throws an argument error for malformed parts', () => {
    const several =
      'Invalid color: a color is exactly one of a name, an index, and an RGB value.';

    expect(() => new Color({})).toThrow(several);
    expect(() => new Color({ name: 'red', rgb: '00cd00' })).toThrow(several);
    expect(() => new Color({ name: 'red', index: 1 })).toThrow(several);
    expect(() => new Color({ index: 1, rgb: '00cd00' })).toThrow(several);
    expect(() => new Color({ name: 'florp' }))
      .toThrow('Unknown color name: `florp`.');
    expect(() => new Color({ index: 256 })).toThrow(FabrivalArgumentError);
    expect(() => new Color({ index: 1.5 })).toThrow(FabrivalArgumentError);
    expect(() => new Color({ rgb: 'abc' })).toThrow(FabrivalArgumentError);
    expect(() => new Color({ rgb: 'gggggg' })).toThrow(FabrivalArgumentError);
  });

  test('reads each value form as the color of that form', () => {
    expect(Color.fromValue(parse('"green"'))).toStrictEqual(Color.GREEN);
    expect(Color.fromValue(parse('"brightCyan"')).sgrParams(true))
      .toStrictEqual([96]);
    expect(Color.fromValue(parse('"xterm200"')).index).toBe(200);
    expect(Color.fromValue(parse('"xterm200"')).form).toBe('xterm256');
    expect(Color.fromValue(parse('"xterm0"')).index).toBe(0);
    expect(Color.fromValue(parse('"xterm255"')).index).toBe(255);
    expect(Color.fromValue(parse('"#a6e22e"')).form).toBe('rgb');
    expect(Color.fromValue(parse('"#A6E22E"')).rgb).toBe('a6e22e');
    expect(Color.fromValue(parse('"#fff"')).rgb).toBe('ffffff');
    expect(Color.fromValue(parse('"#AbC"')).rgb).toBe('aabbcc');
  });

  test('throws an argument error for a value which is not a color, by message', () => {
    const bad = (text, message) => {
      expect(() => Color.fromValue(parse(text))).toThrow(message);
    };

    bad('"florp"', 'Invalid color: `"florp"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"a6e22e"', 'Invalid color: `"a6e22e"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"#a6e2"', 'Invalid color: `"#a6e2"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"xterm256"', 'Invalid color: `"xterm256"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"xterm028"', 'Invalid color: `"xterm028"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"xterm"', 'Invalid color: `"xterm"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('28', 'Invalid color: must be one color, as a string; got a value of type `int`.');
    bad('1.5', 'Invalid color: must be one color, as a string; got a value of type `float`.');
  });

  test('does not take a color given per depth', () => {
    const message =
      'Invalid color: must be one color, as a string; got a value of type `record`.';

    expect(() => Color.fromValue(parse('{ ansi16: "red", rgb: "#123456" }')))
      .toThrow(message);
    expect(() => Color.fromValue(parse('{ rgb: "#00cd00" }'))).toThrow(message);
    expect(() => Color.fromValue(parse('{}'))).toThrow(message);
  });

  test('converts to the string which makes the same color', () => {
    const colors = [
      Color.RED, Color.BRIGHT_WHITE, new Color({ index: 28 }),
      new Color({ rgb: 'a6e22e' })
    ];

    for (const color of colors) {
      expect(Color.fromValue(color.toValue())).toStrictEqual(color);
      expect(Color.fromValue(color.toValue()).form).toBe(color.form);
    }

    expect(Color.RED.toValue().value).toBe('red');
    expect(new Color({ index: 28 }).toValue().value).toBe('xterm28');
    expect(new Color({ rgb: 'A6E22E' }).toValue().value).toBe('#a6e22e');
  });
});
