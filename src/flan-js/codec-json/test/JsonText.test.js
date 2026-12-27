import { JsonText } from '@this/codec-json';
import { FlanRuntimeError } from '@this/error';
import { FlanText } from '@this/text-syntax';

describe('JsonText', () => {
  test('floatText() writes negative zero and the rest as ECMA-262 does', () => {
    expect(JsonText.floatText(-0)).toBe('-0');
    expect(JsonText.floatText(0)).toBe('0');
    expect(JsonText.floatText(1e21)).toBe('1e+21');
    expect(JsonText.floatText(0.000001)).toBe('0.000001');
    expect(JsonText.floatText(0.0000001)).toBe('1e-7');
  });

  test('stringText() quotes and escapes', () => {
    expect(JsonText.stringText('', 'json')).toBe('""');
    expect(JsonText.stringText('a"b\\c\u0000\u001f\u007f/\u2029', 'json'))
      .toBe('"a\\"b\\\\c\\u0000\\u001f\u007f/\u2029"');
    expect(JsonText.stringText('😀𐀀x', 'json')).toBe('"😀𐀀x"');
    expect(JsonText.stringText('\udc00', 'json')).toBe('"\\udc00"');
    expect(JsonText.stringText(FlanText.fromUtf16('\ud83d\uffff\ude00'), 'json'))
      .toBe('"\\ud83d\uffff\\ude00"');
  });

  test('stringText() throws for a split surrogate pair, naming the format', () => {
    const text = FlanText.join('a\ud83d', '\ude00b');

    expect(() => JsonText.stringText(text, 'json')).toThrow(new FlanRuntimeError(
      'Cannot write a string with a split surrogate pair as JSON.'));
    expect(() => JsonText.stringText(text, 'fvj1')).toThrow(new FlanRuntimeError(
      'Cannot write a string with a split surrogate pair as FVJ1.'));
  });
});
