import { JsonText } from '@this/codec-json';

describe('JsonText', () => {
  test('floatText() writes negative zero and the rest as ECMA-262 does', () => {
    expect(JsonText.floatText(-0)).toBe('-0');
    expect(JsonText.floatText(0)).toBe('0');
    expect(JsonText.floatText(1e21)).toBe('1e+21');
    expect(JsonText.floatText(0.000001)).toBe('0.000001');
    expect(JsonText.floatText(0.0000001)).toBe('1e-7');
  });

  test('stringText() quotes and escapes', () => {
    expect(JsonText.stringText('')).toBe('""');
    expect(JsonText.stringText('a"b\\c\u0000\u001f\u007f/\u2029'))
      .toBe('"a\\"b\\\\c\\u0000\\u001f\u007f/\u2029"');
    expect(JsonText.stringText('😀𐀀x')).toBe('"😀𐀀x"');
    expect(JsonText.stringText('\udc00')).toBe('"\\udc00"');
  });
});
