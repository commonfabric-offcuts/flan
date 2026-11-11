import { FabrivalRuntimeError } from '@this/error';
import { Base64Url, StringUtil } from '@this/util';

describe('Base64Url', () => {
  describe('.encode()', () => {
    test('refuses bytes whose text would be longer than a string can be', () => {
      StringUtil._testing_withMaxLength(12, () => {
        expect(Base64Url.encode(new Uint8Array(9))).toBe('AAAAAAAAAAAA');
        expect(() => Base64Url.encode(new Uint8Array(10))).toThrow(
          FabrivalRuntimeError.cannotWriteTooLong(12));
      });
    });
  });
});
