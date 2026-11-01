import { FabrivalArgumentError } from '@this/fabrival';

import { ArgsFormat } from '#p/ArgsFormat';

describe('ArgsFormat', () => {
  test('has the read formats, `string` the default', () => {
    expect(ArgsFormat.FORMATS).toStrictEqual(['fval1', 'fvj1', 'json', 'jsonc', 'string']);
    expect(ArgsFormat.DEFAULT).toBe('string');
  });

  test.each(['string', 'fval1', 'fvj1', 'json', 'jsonc'])('parses `%s`', (text) => {
    expect(ArgsFormat.parse(text)).toBe(text);
  });

  test.each`
    text               | message
    ${''}              | ${'Unknown args format: ``.'}
    ${'bogus'}         | ${'Unknown args format: `bogus`.'}
    ${'multi'}         | ${'Unknown args format: `multi`.'}
    ${'fval1:'}        | ${'`--args-format` takes no variants: `fval1:`.'}
    ${'fval1:compact'} | ${'`--args-format` takes no variants: `fval1:compact`.'}
    ${'string:multi'}  | ${'`--args-format` takes no variants: `string:multi`.'}
  `('rejects `$text`', ({ text, message }) => {
    expect(() => ArgsFormat.parse(text)).toThrow(FabrivalArgumentError);
    expect(() => ArgsFormat.parse(text)).toThrow(message);
  });

  test('rejects a non-string', () => {
    expect(() => ArgsFormat.parse(null)).toThrow(FabrivalArgumentError);
  });
});
