import { FabrivalArgumentError } from '@this/fabrival';

import { ArgFormat } from '#p/ArgFormat';

describe('ArgFormat', () => {
  test('has the read formats, `string` the default', () => {
    expect(ArgFormat.FORMATS)
      .toStrictEqual(['fval1', 'fvj1', 'json', 'jsonc', 'string', 'flan-code']);
    expect(ArgFormat.DEFAULT).toBe('string');
  });

  test.each(['string', 'fval1', 'fvj1', 'json', 'jsonc', 'flan-code'])('parses `%s`', (text) => {
    expect(ArgFormat.parse(text)).toBe(text);
  });

  test.each`
    text               | message
    ${''}              | ${'Unknown arg format: ``.'}
    ${'bogus'}         | ${'Unknown arg format: `bogus`.'}
    ${'multi'}         | ${'Unknown arg format: `multi`.'}
    ${'fval1:'}        | ${'`--arg-format` takes no variants: `fval1:`.'}
    ${'fval1:compact'} | ${'`--arg-format` takes no variants: `fval1:compact`.'}
    ${'string:multi'}  | ${'`--arg-format` takes no variants: `string:multi`.'}
  `('throws an argument error for `$text`', ({ text, message }) => {
    expect(() => ArgFormat.parse(text)).toThrow(FabrivalArgumentError);
    expect(() => ArgFormat.parse(text)).toThrow(message);
  });

  test('throws an argument error for a non-string', () => {
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => ArgFormat.parse(null)).toThrow(FabrivalArgumentError);
  });
});
