import { FabrivalArgumentError } from '@this/fabrival';

import { ColorMode } from '#x/ColorMode';

describe('ColorMode', () => {
  test('names the modes and the option values', () => {
    expect(ColorMode.MODES).toStrictEqual(['light', 'dark']);
    expect(ColorMode.OPTION_VALUES).toStrictEqual(['light', 'dark', 'auto']);
    expect(ColorMode.QUERY).toBe('\x1b]11;?\x07');
  });

  test.each([
    ['\x1b]11;rgb:1e1e/1e1e/1e1e\x07', { r: 0x1e, g: 0x1e, b: 0x1e }],
    ['\x1b]11;rgb:ffff/ffff/ffff\x1b\\', { r: 255, g: 255, b: 255 }],
    ['\x1b]11;rgb:f/8/0\x07', { r: 0xff, g: 0x88, b: 0 }],
    ['\x1b]11;rgb:1e/2f/30\x07', { r: 0x1e, g: 0x2f, b: 0x30 }],
    ['\x1b]11;rgb:123/456/789\x07', { r: 0x12, g: 0x45, b: 0x78 }],
    ['\x1b]11;rgb:ABCD/0000/ffff\x1b\\', { r: 0xab, g: 0, b: 0xff }],
    ['junk\x1b]11;rgb:10/20/30\x07more', { r: 0x10, g: 0x20, b: 0x30 }]
  ])('parses the reply %j', (text, want) => {
    expect(ColorMode.parseOscReply(text)).toStrictEqual(want);
  });

  test.each([
    '', '\x1b]11;rgb:1e1e/1e1e/1e1e', '\x1b]11;rgb:1e1e/1e1e\x07',
    '\x1b]11;rgb:12345/1/1\x07', '\x1b]11;rgb:zz/zz/zz\x07',
    '\x1b]10;rgb:ff/ff/ff\x07', '\x1b]11;#ffffff\x07', 'rgb:ff/ff/ff\x07'
  ])('finds no reply in %j', (text) => {
    expect(ColorMode.parseOscReply(text)).toBeNull();
  });

  test('judges a color by its luma, light at 128 and above', () => {
    expect(ColorMode.modeOf({ r: 0, g: 0, b: 0 })).toBe('dark');
    expect(ColorMode.modeOf({ r: 255, g: 255, b: 255 })).toBe('light');
    expect(ColorMode.modeOf({ r: 0x1e, g: 0x1e, b: 0x1e })).toBe('dark');
    expect(ColorMode.modeOf({ r: 128, g: 128, b: 128 })).toBe('light');
    expect(ColorMode.modeOf({ r: 127, g: 127, b: 127 })).toBe('dark');
    expect(ColorMode.modeOf({ r: 255, g: 0, b: 0 })).toBe('dark');
    expect(ColorMode.modeOf({ r: 0, g: 255, b: 0 })).toBe('light');
    expect(ColorMode.modeOf({ r: 0, g: 0, b: 255 })).toBe('dark');
  });

  test('checks its arguments', () => {
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => ColorMode.parseOscReply(null)).toThrow(FabrivalArgumentError);
    expect(() => ColorMode.modeOf({ r: -1, g: 0, b: 0 }))
      .toThrow(FabrivalArgumentError);
    expect(() => ColorMode.modeOf({ r: 0, g: 256, b: 0 }))
      .toThrow(FabrivalArgumentError);
    expect(() => ColorMode.modeOf({ r: 0, g: 0, b: 1.5 }))
      .toThrow(FabrivalArgumentError);
  });
});
