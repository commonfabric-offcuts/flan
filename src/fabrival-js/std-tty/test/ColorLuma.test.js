import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalArgError } from '@this/error';
import { ColorLuma } from '@this/std-tty';

const parse = (text) => Fval1Parser.parseOne(text);

describe('ColorLuma.modeOf()', () => {
  test.each`
    r      | g      | b      | mode
    ${0}   | ${0}   | ${0}   | ${'dark'}
    ${255} | ${255} | ${255} | ${'light'}
    ${128} | ${128} | ${128} | ${'light'}
    ${127} | ${127} | ${127} | ${'dark'}
    ${0}   | ${219} | ${0}   | ${'light'}
    ${0}   | ${218} | ${0}   | ${'dark'}
    ${255} | ${0}   | ${255} | ${'dark'}
  `('judges ($r, $g, $b) $mode', ({ r, g, b, mode }) => {
    expect(ColorLuma.modeOf({ r, g, b })).toBe(mode);
  });

  test('is light exactly at the threshold luma, 128', () => {
    // With equal components, the luma is the component: 128 * 1000 exactly.
    expect(ColorLuma.modeOf({ r: 128, g: 128, b: 128 })).toBe('light');
    expect(ColorLuma.modeOf({ r: 127, g: 127, b: 127 })).toBe('dark');
    expect(ColorLuma.LIGHT_LUMA).toBe(128);
  });

  test.each`
    color
    ${{ r: -1, g: 0, b: 0 }}
    ${{ r: 0, g: 256, b: 0 }}
    ${{ r: 0, g: 0, b: 1.5 }}
    ${{ r: 0, g: 0 }}
  `('rejects $color', ({ color }) => {
    expect(() => ColorLuma.modeOf(color)).toThrow(FabrivalArgError);
  });
});

describe('ColorLuma.modeOfValue()', () => {
  test.each`
    text                                    | mode
    ${'"#ffffff"'}                          | ${'light'}
    ${'"#000"'}                             | ${'dark'}
    ${'"white"'}                            | ${'light'}
    ${'"black"'}                            | ${'dark'}
    ${'"xterm231"'}                         | ${'light'}
    ${'"xterm232"'}                         | ${'dark'}
    ${'{ ansi16: "white", rgb: "#101010" }'} | ${'dark'}
    ${'{ ansi16: "black" }'}                | ${'dark'}
  `('judges $text $mode', ({ text, mode }) => {
    expect(ColorLuma.modeOfValue(parse(text))).toBe(mode);
  });

  test.each(['"bogus"', '1', '{ rgb: "red" }', '{}'])('rejects %s', (text) => {
    expect(() => ColorLuma.modeOfValue(parse(text)))
      .toThrow(FabrivalArgError);
  });
});
