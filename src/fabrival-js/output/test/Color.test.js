import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgumentError } from '@this/error';
import { Color } from '@this/output';

/**
 * Gets a member of a record value which has it.
 *
 * @param {*} record The record.
 * @param {string} key The key.
 * @returns {*} The member.
 */
const member = (record, key) => record.getElseNull(key);

const parse = (text) => Fval1Parser.parseOne(text);

describe('Color', () => {
  test('knows the sixteen standard colors at their xterm values', () => {
    expect(Color.NAMES.length).toBe(16);
    expect(Color.GREEN.name).toBe('green');
    expect(Color.GREEN.codeAnsi16).toBe(32);
    expect(Color.GREEN.index).toBe(2);
    expect(Color.GREEN.rgb).toBe('00cd00');
    expect(Color.GREEN.rgbComponents).toStrictEqual([0, 205, 0]);
    expect(Color.BRIGHT_BLACK.codeAnsi16).toBe(90);
    expect(Color.BRIGHT_BLACK.index).toBe(8);
    expect(Color.BRIGHT_BLACK.rgb).toBe('7f7f7f');
    expect(Color.BRIGHT_WHITE.codeAnsi16).toBe(97);
    expect(Color.BRIGHT_WHITE.index).toBe(15);
    expect(Color.BRIGHT_WHITE.rgb).toBe('ffffff');
  });

  test('derives upward from a name through the xterm table', () => {
    const color = new Color({ name: 'blue' });

    expect(color.index).toBe(4);
    expect(color.rgb).toBe('0000ee');
  });

  test('derives from an index: xterm RGB upward, nearest name downward', () => {
    expect(new Color({ index: 16 }).rgb).toBe('000000');
    expect(new Color({ index: 16 }).name).toBe('black');
    expect(new Color({ index: 196 }).rgb).toBe('ff0000');
    expect(new Color({ index: 196 }).name).toBe('brightRed');
    expect(new Color({ index: 200 }).rgb).toBe('ff00d7');
    expect(new Color({ index: 200 }).name).toBe('brightMagenta');
    expect(new Color({ index: 232 }).rgb).toBe('080808');
    expect(new Color({ index: 255 }).rgb).toBe('eeeeee');
    expect(new Color({ index: 255 }).name).toBe('white');
    expect(new Color({ index: 3 }).name).toBe('yellow');
  });

  test('derives from RGB: nearest cube or ramp index, nearest name', () => {
    const color = new Color({ rgb: 'A6E22E' });

    expect(color.rgb).toBe('a6e22e');
    expect(color.index).toBe(148);
    expect(color.name).toBe('yellow');
    expect(new Color({ rgb: '000000' }).index).toBe(16);
    expect(new Color({ rgb: '808080' }).index).toBe(244);
    expect(new Color({ rgb: '808080' }).name).toBe('brightBlack');
  });

  test('breaks a tie toward the lowest index', () => {
    // Blue 115 is exactly between cube levels 95 and 135, so indices 17 and
    // 18 are equidistant, and 17 wins.
    expect(new Color({ rgb: '000073' }).index).toBe(17);
  });

  test('keeps what is given and derives only the rest', () => {
    const color = new Color({ name: 'red', rgb: '00cd00' });

    expect(color.name).toBe('red');
    expect(color.rgb).toBe('00cd00');
    expect(color.index).toBe(40);
    expect(new Color({ name: 'red', index: 200 }).rgb).toBe('ff00d7');
  });

  test('throws an argument error for malformed parts', () => {
    expect(() => new Color({})).toThrow('Invalid color: no depth given.');
    expect(() => new Color({ name: 'florp' }))
      .toThrow('Unknown color name: `florp`.');
    expect(() => new Color({ index: 256 })).toThrow(FabrivalArgumentError);
    expect(() => new Color({ index: 1.5 })).toThrow(FabrivalArgumentError);
    expect(() => new Color({ rgb: 'abc' })).toThrow(FabrivalArgumentError);
    expect(() => new Color({ rgb: 'gggggg' })).toThrow(FabrivalArgumentError);
  });

  test('reads each value form', () => {
    expect(Color.fromValue(parse('"green"'))).toStrictEqual(Color.GREEN);
    expect(Color.fromValue(parse('"brightCyan"')).codeAnsi16).toBe(96);
    expect(Color.fromValue(parse('"xterm200"')).index).toBe(200);
    expect(Color.fromValue(parse('"xterm0"')).index).toBe(0);
    expect(Color.fromValue(parse('"xterm255"')).index).toBe(255);
    expect(Color.fromValue(parse('"#a6e22e"')).index).toBe(148);
    expect(Color.fromValue(parse('"#A6E22E"')).rgb).toBe('a6e22e');
    expect(Color.fromValue(parse('"#fff"')).rgb).toBe('ffffff');
    expect(Color.fromValue(parse('"#AbC"')).rgb).toBe('aabbcc');

    const explicit = Color.fromValue(parse('{ ansi16: "red", xterm256: "xterm9", rgb: "#123456" }'));

    expect(explicit.name).toBe('red');
    expect(explicit.index).toBe(9);
    expect(explicit.rgb).toBe('123456');
    expect(Color.fromValue(parse('{ rgb: "#00cd00" }')).name).toBe('green');
    expect(Color.fromValue(parse('{ rgb: "#0c0" }')).name).toBe('green');
  });

  test('throws an argument error for a value which is not a color, by message', () => {
    const bad = (text, message) => {
      expect(() => Color.fromValue(parse(text))).toThrow(message);
    };

    bad('"florp"', 'Invalid color: `"florp"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"a6e22e"', 'Invalid color: `"a6e22e"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"#a6e2"', 'Invalid color: `"#a6e2"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('28', 'Invalid color: a value of type `int` is not a color.');
    bad('"xterm256"', 'Invalid color: `"xterm256"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"xterm028"', 'Invalid color: `"xterm028"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('"xterm"', 'Invalid color: `"xterm"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).');
    bad('1.5', 'Invalid color: a value of type `float` is not a color.');
    bad('{}', 'Invalid color: no depth given.');
    bad('{ ansi16: 1 }', 'Invalid color: `ansi16` must be a standard color name.');
    bad('{ xterm256: "red" }', 'Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`.');
    bad('{ xterm256: 9 }', 'Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`.');
    bad('{ rgb: 1 }', 'Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits).');
    bad('{ rgb: "00cd00" }', 'Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits).');
    bad('{ "24": "red" }', 'Invalid color: unknown depth `24`.');
  });

  test('converts to a value which makes the same color', () => {
    const colors = [
      Color.RED, Color.BRIGHT_WHITE, new Color({ index: 28 }),
      new Color({ rgb: 'a6e22e' }), new Color({ name: 'blue', rgb: '5454b4' }),
      new Color({ name: 'black', index: 200, rgb: 'ffffff' })
    ];

    for (const color of colors) {
      const back = Color.fromValue(color.toValue());

      expect(back.name).toBe(color.name);
      expect(back.index).toBe(color.index);
      expect(back.rgb).toBe(color.rgb);
    }

    expect(Color.RED.toValue().typeName).toBe('record');
    expect(member(Color.RED.toValue(), 'ansi16').value).toBe('red');
    expect(member(Color.RED.toValue(), 'xterm256').value).toBe('xterm1');
    expect(member(Color.RED.toValue(), 'rgb').value).toBe('#cd0000');
  });
});
