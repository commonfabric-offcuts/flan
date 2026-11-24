import { FabrivalArgumentError } from '@this/fabrival';

import { WriteFormat } from '#p/WriteFormat';

const parts = (wf) =>
  ({ format: wf.format, indented: wf.indented, prefixed: wf.prefixed });

describe('WriteFormat', () => {
  test('holds its parts, frozen, and checks them', () => {
    const wf = new WriteFormat('jsonc', false, true);

    expect(parts(wf)).toStrictEqual(
      { format: 'jsonc', indented: false, prefixed: true });
    expect(Object.isFrozen(wf)).toBe(true);

    expect(() => new WriteFormat('fval', true, false))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a string for a boolean, on purpose
    expect(() => new WriteFormat('fval1', 'yes', false))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a boolean, on purpose
    expect(() => new WriteFormat('fval1', true, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new WriteFormat('fvj1', true, false))
      .toThrow(FabrivalArgumentError);
    expect(() => new WriteFormat('fvj1', false, true))
      .toThrow(FabrivalArgumentError);
    expect(() => new WriteFormat('json', true, true))
      .toThrow(FabrivalArgumentError);
    expect(() => new WriteFormat('debug', false, true))
      .toThrow(FabrivalArgumentError);
  });

  test('has the default `fval1:simple-indented`', () => {
    expect(parts(WriteFormat.DEFAULT)).toStrictEqual(
      { format: 'fval1', indented: true, prefixed: false });
  });

  test.each`
    text                               | format     | indented | prefixed
    ${'fval1'}                         | ${'fval1'} | ${true}  | ${false}
    ${'fval1:simple-indented'}         | ${'fval1'} | ${true}  | ${false}
    ${'fval1:compact'}                 | ${'fval1'} | ${false} | ${false}
    ${'fval1:prefixed'}                | ${'fval1'} | ${true}  | ${true}
    ${'fval1:compact,prefixed'}        | ${'fval1'} | ${false} | ${true}
    ${'fval1:prefixed,compact'}        | ${'fval1'} | ${false} | ${true}
    ${'fval1:simple-indented,prefixed'}| ${'fval1'} | ${true}  | ${true}
    ${'simple-indented'}               | ${'fval1'} | ${true}  | ${false}
    ${'compact'}                       | ${'fval1'} | ${false} | ${false}
    ${'prefixed'}                      | ${'fval1'} | ${true}  | ${true}
    ${'compact,prefixed'}              | ${'fval1'} | ${false} | ${true}
    ${'prefixed,simple-indented'}      | ${'fval1'} | ${true}  | ${true}
    ${'fvj1'}                          | ${'fvj1'}  | ${false} | ${false}
    ${'json'}                          | ${'json'}  | ${true}  | ${false}
    ${'json:simple-indented'}          | ${'json'}  | ${true}  | ${false}
    ${'json:compact'}                  | ${'json'}  | ${false} | ${false}
    ${'jsonc'}                         | ${'jsonc'} | ${true}  | ${false}
    ${'jsonc:compact'}                 | ${'jsonc'} | ${false} | ${false}
    ${'jsonc:prefixed'}                | ${'jsonc'} | ${true}  | ${true}
    ${'jsonc:compact,prefixed'}        | ${'jsonc'} | ${false} | ${true}
    ${'debug'}                         | ${'debug'} | ${true}  | ${false}
    ${'debug:simple-indented'}         | ${'debug'} | ${true}  | ${false}
    ${'debug:compact'}                 | ${'debug'} | ${false} | ${false}
  `('parses `$text`', ({ text, format, indented, prefixed }) => {
    expect(parts(WriteFormat.parse(text)))
      .toStrictEqual({ format, indented, prefixed });
  });

  test.each`
    text                              | message
    ${''}                             | ${'Unknown write format: ``.'}
    ${'fval'}                         | ${'Unknown write format: `fval`.'}
    ${'xml'}                          | ${'Unknown write format: `xml`.'}
    ${'xml:compact'}                  | ${'Unknown write format: `xml`.'}
    ${'jsonc,prefixed'}               | ${'`--write-format` takes a colon between a format and its variants: write `jsonc:prefixed`.'}
    ${'jsonc,compact,prefixed'}       | ${'`--write-format` takes a colon between a format and its variants: write `jsonc:compact,prefixed`.'}
    ${'fval1:tight'}                  | ${'Unknown write-format variant: `tight`.'}
    ${'json:compact,tight'}           | ${'Unknown write-format variant: `tight`.'}
    ${'fval1:'}                       | ${'`--write-format` has an empty variant: `fval1:`.'}
    ${'fval1:,compact'}               | ${'`--write-format` has an empty variant: `fval1:,compact`.'}
    ${'fval1:compact,'}               | ${'`--write-format` has an empty variant: `fval1:compact,`.'}
    ${'compact,'}                     | ${'`--write-format` has an empty variant: `compact,`.'}
    ${'fval1:compact,compact'}        | ${'`--write-format` repeats `compact`.'}
    ${'prefixed,prefixed'}            | ${'`--write-format` repeats `prefixed`.'}
    ${'fval1:simple-indented,compact'}| ${'`--write-format` cannot combine `simple-indented` with `compact`.'}
    ${'compact,simple-indented'}      | ${'`--write-format` cannot combine `simple-indented` with `compact`.'}
    ${'fvj1:compact'}                 | ${'`fvj1` takes no `--write-format` variants.'}
    ${'fvj1:prefixed'}                | ${'`fvj1` takes no `--write-format` variants.'}
    ${'json:prefixed'}                | ${'`json` does not take the `prefixed` variant (`jsonc` does).'}
    ${'json:compact,prefixed'}        | ${'`json` does not take the `prefixed` variant (`jsonc` does).'}
    ${'debug:prefixed'}               | ${'`debug` does not take the `prefixed` variant.'}
    ${'debug:compact,prefixed'}       | ${'`debug` does not take the `prefixed` variant.'}
  `('throws an argument error for `$text`', ({ text, message }) => {
    expect(() => WriteFormat.parse(text)).toThrow(FabrivalArgumentError);
    expect(() => WriteFormat.parse(text)).toThrow(message);
  });

  test('takes a variant\'s name before a colon as an unknown format', () => {
    expect(() => WriteFormat.parse('compact:prefixed'))
      .toThrow(FabrivalArgumentError);
    expect(() => WriteFormat.parse('compact:prefixed'))
      .toThrow('Unknown write format: `compact`.');
  });

  test('requires a string', () => {
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => WriteFormat.parse(null)).toThrow(FabrivalArgumentError);
  });
});
