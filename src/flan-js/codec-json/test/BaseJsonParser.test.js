import { BaseJsonParser, JsonParser, JsoncParser } from '@this/codec-json';
import { FlanInternalError } from '@this/error';

describe('BaseJsonParser', () => {
  test('is abstract', () => {
    expect(() => BaseJsonParser.parseOne('1')).toThrow(FlanInternalError);
    expect(() => new BaseJsonParser('1')).toThrow('_impl_newTokenizer');
  });

  test('is the base of both concrete parsers', () => {
    expect(new JsonParser('1')).toBeInstanceOf(BaseJsonParser);
    expect(new JsoncParser('1')).toBeInstanceOf(BaseJsonParser);
  });
});
