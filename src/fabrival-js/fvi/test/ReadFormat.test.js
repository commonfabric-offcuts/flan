import { FabrivalArgumentError } from '@this/fabrival';

import { ReadFormat } from '#p/ReadFormat';

const parts = (rf) => ({
  format:      rf.format,
  multi:       rf.multi,
  separator:   rf.separator,
  hasVariants: rf.hasVariants
});

describe('ReadFormat', () => {
  test('holds its parts, frozen, and checks them', () => {
    const rf = new ReadFormat('string', true, 'null-terminated', true);

    expect(parts(rf)).toStrictEqual({
      format: 'string', multi: true, separator: 'null-terminated',
      hasVariants: true
    });
    expect(rf.isString).toBe(true);
    expect(rf.wholeFile).toBe(false);
    expect(Object.isFrozen(rf)).toBe(true);

    expect(() => new ReadFormat('fval', true, null))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a string for a boolean, on purpose
    expect(() => new ReadFormat('fval1', 'yes', null))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a string for a boolean, on purpose
    expect(() => new ReadFormat('fval1', true, null, 'no'))
      .toThrow(FabrivalArgumentError);
    // A separator belongs to `string` with `multi` only, and is required
    // there.
    expect(() => new ReadFormat('fval1', true, 'newline-separated'))
      .toThrow(FabrivalArgumentError);
    expect(() => new ReadFormat('string', false, 'newline-separated'))
      .toThrow(FabrivalArgumentError);
    expect(() => new ReadFormat('string', true, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new ReadFormat('string', true, 'spaces'))
      .toThrow(FabrivalArgumentError);
  });

  test('has the default `fval1:multi`', () => {
    expect(parts(ReadFormat.DEFAULT)).toStrictEqual(
      { format: 'fval1', multi: true, separator: null, hasVariants: false });
    expect(ReadFormat.DEFAULT.isString).toBe(false);
    expect(ReadFormat.DEFAULT.wholeFile).toBe(false);
  });

  test('lists its formats and variants', () => {
    expect(ReadFormat.FORMATS)
      .toStrictEqual(['fval1', 'fvj1', 'json', 'jsonc', 'string', 'flan-code']);
    expect(ReadFormat.VARIANTS).toStrictEqual([
      'multi', 'whole-file', 'newline-separated', 'newline-terminated',
      'null-separated', 'null-terminated'
    ]);
  });

  test.each`
    text                                    | format      | multi    | separator              | hasVariants
    ${'fval1'}                              | ${'fval1'}  | ${true}  | ${null}                | ${false}
    ${'fvj1'}                               | ${'fvj1'}   | ${true}  | ${null}                | ${false}
    ${'json'}                               | ${'json'}   | ${true}  | ${null}                | ${false}
    ${'jsonc'}                              | ${'jsonc'}  | ${true}  | ${null}                | ${false}
    ${'string'}                             | ${'string'} | ${true}  | ${'newline-separated'} | ${false}
    ${'fval1:multi'}                        | ${'fval1'}  | ${true}  | ${null}                | ${true}
    ${'fval1:whole-file'}                   | ${'fval1'}  | ${false} | ${null}                | ${true}
    ${'fvj1:whole-file'}                    | ${'fvj1'}   | ${false} | ${null}                | ${true}
    ${'jsonc:whole-file'}                   | ${'jsonc'}  | ${false} | ${null}                | ${true}
    ${'string:whole-file'}                  | ${'string'} | ${false} | ${null}                | ${true}
    ${'string:multi'}                       | ${'string'} | ${true}  | ${'newline-separated'} | ${true}
    ${'string:newline-separated'}           | ${'string'} | ${true}  | ${'newline-separated'} | ${true}
    ${'string:newline-terminated'}          | ${'string'} | ${true}  | ${'newline-terminated'} | ${true}
    ${'string:null-separated'}              | ${'string'} | ${true}  | ${'null-separated'}    | ${true}
    ${'string:null-terminated'}             | ${'string'} | ${true}  | ${'null-terminated'}   | ${true}
    ${'string:multi,null-terminated'}       | ${'string'} | ${true}  | ${'null-terminated'}   | ${true}
    ${'string:null-terminated,multi'}       | ${'string'} | ${true}  | ${'null-terminated'}   | ${true}
  `('parses `$text`', ({ text, format, multi, separator, hasVariants }) => {
    expect(parts(ReadFormat.parse(text)))
      .toStrictEqual({ format, multi, separator, hasVariants });
  });

  test.each`
    text                                   | message
    ${''}                                  | ${'Unknown read format: ``.'}
    ${'fval'}                              | ${'Unknown read format: `fval`.'}
    ${'whole-file'}                        | ${'`whole-file` is a variant, not a format: write `fval1:whole-file`.'}
    ${'multi'}                             | ${'`multi` is a variant, not a format: write `fval1:multi`.'}
    ${'fvj1,multi'}                        | ${'`--read-format` takes a colon between a format and its variants: write `fvj1:multi`.'}
    ${'fval:multi'}                        | ${'Unknown read format: `fval`.'}
    ${'fval1:'}                            | ${'`--read-format` has an empty variant: `fval1:`.'}
    ${'fval1:,multi'}                      | ${'`--read-format` has an empty variant: `fval1:,multi`.'}
    ${'fval1:compact'}                     | ${'Unknown read-format variant: `compact`.'}
    ${'fval1:multi,multi'}                 | ${'`--read-format` repeats `multi`.'}
    ${'fval1:multi,whole-file'}            | ${'`--read-format` cannot combine `multi` with `whole-file`.'}
    ${'string:whole-file,multi'}           | ${'`--read-format` cannot combine `multi` with `whole-file`.'}
    ${'fval1:newline-separated'}           | ${'`fval1` does not take the `newline-separated` variant (`string` does).'}
    ${'fvj1:multi,null-terminated'}        | ${'`fvj1` does not take the `null-terminated` variant (`string` does).'}
    ${'string:whole-file,null-separated'}  | ${'`--read-format` cannot combine `whole-file` with `null-separated`.'}
    ${'string:newline-separated,null-separated'} | ${'`--read-format` cannot combine `newline-separated` with `null-separated`.'}
    ${'string:null-terminated,newline-terminated,null-separated'} | ${'`--read-format` cannot combine `null-terminated` with `newline-terminated`.'}
  `('throws an argument error for `$text`', ({ text, message }) => {
    expect(() => ReadFormat.parse(text)).toThrow(FabrivalArgumentError);
    expect(() => ReadFormat.parse(text)).toThrow(message);
  });

  test('throws an argument error for a non-string', () => {
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => ReadFormat.parse(null)).toThrow(FabrivalArgumentError);
  });
});
