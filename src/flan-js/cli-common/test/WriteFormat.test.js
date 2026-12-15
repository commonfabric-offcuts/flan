import { FlanArgError } from '@this/error';

import { WriteFormat } from '#x/WriteFormat';

const parts = (wf) =>
  ({ format: wf.format, indented: wf.indented, prefixed: wf.prefixed });

describe('WriteFormat', () => {
  test('holds its parts, frozen, and checks them', () => {
    const wf = new WriteFormat('jsonc', false, true);

    expect(parts(wf)).toStrictEqual(
      { format: 'jsonc', indented: false, prefixed: true });
    expect(Object.isFrozen(wf)).toBe(true);

    expect(() => new WriteFormat('fval', true, false))
      .toThrow(FlanArgError);
    // @ts-expect-error: a string for a boolean, on purpose
    expect(() => new WriteFormat('fval1', 'yes', false))
      .toThrow(FlanArgError);
    // @ts-expect-error: `null` for a boolean, on purpose
    expect(() => new WriteFormat('fval1', true, null))
      .toThrow(FlanArgError);
    expect(() => new WriteFormat('fvj1', true, false))
      .toThrow(FlanArgError);
    expect(() => new WriteFormat('fvj1', false, true))
      .toThrow(FlanArgError);
    expect(() => new WriteFormat('json', true, true))
      .toThrow(FlanArgError);
    expect(() => new WriteFormat('debug', false, true))
      .toThrow(FlanArgError);
  });

  test('has the default `fval1:indented`', () => {
    expect(parts(WriteFormat.DEFAULT)).toStrictEqual(
      { format: 'fval1', indented: true, prefixed: false });
  });

  test.each`
    text                               | format     | indented | prefixed
    ${'fval1'}                         | ${'fval1'} | ${true}  | ${false}
    ${'fval1:indented'}         | ${'fval1'} | ${true}  | ${false}
    ${'fval1:compact'}                 | ${'fval1'} | ${false} | ${false}
    ${'fval1:prefixed'}                | ${'fval1'} | ${true}  | ${true}
    ${'fval1:compact,prefixed'}        | ${'fval1'} | ${false} | ${true}
    ${'fval1:prefixed,compact'}        | ${'fval1'} | ${false} | ${true}
    ${'fval1:indented,prefixed'}| ${'fval1'} | ${true}  | ${true}
    ${'indented'}               | ${'fval1'} | ${true}  | ${false}
    ${'compact'}                       | ${'fval1'} | ${false} | ${false}
    ${'prefixed'}                      | ${'fval1'} | ${true}  | ${true}
    ${'compact,prefixed'}              | ${'fval1'} | ${false} | ${true}
    ${'prefixed,indented'}      | ${'fval1'} | ${true}  | ${true}
    ${'fvj1'}                          | ${'fvj1'}  | ${false} | ${false}
    ${'json'}                          | ${'json'}  | ${true}  | ${false}
    ${'json:indented'}          | ${'json'}  | ${true}  | ${false}
    ${'json:compact'}                  | ${'json'}  | ${false} | ${false}
    ${'jsonc'}                         | ${'jsonc'} | ${true}  | ${false}
    ${'jsonc:compact'}                 | ${'jsonc'} | ${false} | ${false}
    ${'jsonc:prefixed'}                | ${'jsonc'} | ${true}  | ${true}
    ${'jsonc:compact,prefixed'}        | ${'jsonc'} | ${false} | ${true}
    ${'debug'}                         | ${'debug'} | ${true}  | ${false}
    ${'debug:indented'}         | ${'debug'} | ${true}  | ${false}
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
    ${'fval1:indented,compact'}| ${'`--write-format` cannot combine `indented` with `compact`.'}
    ${'compact,indented'}      | ${'`--write-format` cannot combine `indented` with `compact`.'}
    ${'fvj1:compact'}                 | ${'`fvj1` takes no `--write-format` variants.'}
    ${'fvj1:prefixed'}                | ${'`fvj1` takes no `--write-format` variants.'}
    ${'json:prefixed'}                | ${'`json` does not take the `prefixed` variant (`jsonc` does).'}
    ${'json:compact,prefixed'}        | ${'`json` does not take the `prefixed` variant (`jsonc` does).'}
    ${'debug:prefixed'}               | ${'`debug` does not take the `prefixed` variant.'}
    ${'debug:compact,prefixed'}       | ${'`debug` does not take the `prefixed` variant.'}
  `('throws an argument error for `$text`', ({ text, message }) => {
    expect(() => WriteFormat.parse(text)).toThrow(FlanArgError);
    expect(() => WriteFormat.parse(text)).toThrow(message);
  });

  test.each`
    text                              | format     | indent
    ${'fval1'}                        | ${'fval1'} | ${null}
    ${'fval1:indent=4'}               | ${'fval1'} | ${4}
    ${'indent=1'}                     | ${'fval1'} | ${1}
    ${'indent=16'}                    | ${'fval1'} | ${16}
    ${'fval1:indented,indent=3'}      | ${'fval1'} | ${3}
    ${'fval1:indent=3,prefixed'}      | ${'fval1'} | ${3}
    ${'json:indent=02'}               | ${'json'}  | ${2}
    ${'jsonc:prefixed,indent=8'}      | ${'jsonc'} | ${8}
    ${'debug:indent=5'}               | ${'debug'} | ${5}
  `('parses the indent of `$text`', ({ text, format, indent }) => {
    const wf = WriteFormat.parse(text);

    expect(wf.format).toBe(format);
    expect(wf.indent).toBe(indent);
    expect(wf.indented).toBe(true);
  });

  test.each`
    text                              | message
    ${'fval1:compact,indent=4'}       | ${'`--write-format` cannot combine `indent` with `compact`.'}
    ${'indent=4,compact'}             | ${'`--write-format` cannot combine `indent` with `compact`.'}
    ${'fvj1:indent=4'}                | ${'`fvj1` takes no `--write-format` variants.'}
    ${'fval1:indent=0'}               | ${'`--write-format` variant `indent` must be an integer from 1 through 16; got `0`.'}
    ${'fval1:indent=17'}              | ${'`--write-format` variant `indent` must be an integer from 1 through 16; got `17`.'}
    ${'fval1:indent=-1'}              | ${'`--write-format` variant `indent` must be an integer from 1 through 16; got `-1`.'}
    ${'fval1:indent=1.5'}             | ${'`--write-format` variant `indent` must be an integer from 1 through 16; got `1.5`.'}
    ${'fval1:indent=0x4'}             | ${'`--write-format` variant `indent` must be an integer from 1 through 16; got `0x4`.'}
    ${'fval1:indent='}                | ${'`--write-format` variant `indent` must be an integer from 1 through 16; got ``.'}
    ${'fval1:indent'}                 | ${'`--write-format` variant `indent` takes a value: write `indent=<value>`.'}
    ${'indent'}                       | ${'`--write-format` variant `indent` takes a value: write `indent=<value>`.'}
    ${'fval1:indent=2,indent=4'}      | ${'`--write-format` repeats `indent`.'}
    ${'fval1:compact=1'}              | ${'`--write-format` variant `compact` takes no value: `compact=1`.'}
    ${'fval1:tight=1'}                | ${'Unknown write-format variant: `tight`.'}
    ${'fvj1,indented,indent=4'}       | ${'`--write-format` takes a colon between a format and its variants: write `fvj1:indented,indent=4`.'}
  `('throws an argument error for `$text`', ({ text, message }) => {
    expect(() => WriteFormat.parse(text)).toThrow(FlanArgError);
    expect(() => WriteFormat.parse(text)).toThrow(message);
  });

  test('holds an indent only with the indented form, in range', () => {
    expect(new WriteFormat('fval1', true, false, 4).indent).toBe(4);
    expect(new WriteFormat('fval1', true, false).indent).toBeNull();
    expect(() => new WriteFormat('fval1', false, false, 4))
      .toThrow(FlanArgError);
    expect(() => new WriteFormat('fval1', true, false, 0))
      .toThrow(FlanArgError);
    expect(() => new WriteFormat('fval1', true, false, 17))
      .toThrow(FlanArgError);
    expect(() => new WriteFormat('fval1', true, false, 2.5))
      .toThrow(FlanArgError);
  });

  test('takes a variant\'s name before a colon as an unknown format', () => {
    expect(() => WriteFormat.parse('compact:prefixed'))
      .toThrow(FlanArgError);
    expect(() => WriteFormat.parse('compact:prefixed'))
      .toThrow('Unknown write format: `compact`.');
  });

  test('requires a string', () => {
    // @ts-expect-error: `null` for a string, on purpose
    expect(() => WriteFormat.parse(null)).toThrow(FlanArgError);
  });
});
