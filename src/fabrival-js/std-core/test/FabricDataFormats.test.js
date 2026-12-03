import {
  FabricInstance, FabricRecord, FabricSymbol
} from '@this/data-model';
import {
  FabricCore, FabricDataFormat, FabricDataFormats
} from '@this/std-core';

/**
 * Gets a format by name, as the getter call of the name does.
 *
 * @param {string} name The name.
 * @returns {*} The format.
 */
const getter = (name) =>
  /** @type {*} */ (FabricDataFormats.INSTANCE)[`_model_get ${name}`]();

describe('FabricDataFormats', () => {
  test('is `core.dataFormats`, an instance tagged `core.DataFormats`', () => {
    const core = /** @type {*} */ (FabricCore.INSTANCE);

    expect(core['_model_get dataFormats']()).toBe(FabricDataFormats.INSTANCE);
    expect(FabricDataFormats.INSTANCE).toBeInstanceOf(FabricInstance);
    expect(FabricDataFormats.INSTANCE.tag)
      .toStrictEqual(new FabricSymbol('core.DataFormats'));
  });

  test('holds each format by name, in its payload and by its getter', () => {
    const payload =
      /** @type {FabricRecord} */ (FabricDataFormats.INSTANCE.payload);
    const names   =
      ['debug', 'flanCode', 'fval1', 'fvj1', 'json', 'jsonc', 'string'];

    expect([...payload.keys()]).toStrictEqual(names);

    for (const name of names) {
      const format = getter(name);

      expect(format).toBeInstanceOf(FabricDataFormat);
      expect(format.formatName).toBe(name);
      expect(payload.getElseNull(name)).toBe(format);
      expect(FabricDataFormats.forNameElseNull(name)).toBe(format);
      expect(format.tag).toStrictEqual(new FabricSymbol('core.DataFormat'));
      expect(format.payload).toStrictEqual(
        new FabricRecord([['name', new FabricSymbol(name)]]));
    }

    expect(FabricDataFormats.forNameElseNull('yaml')).toBeNull();
  });

  test.each`
    name        | read     | write
    ${'debug'}    | ${false} | ${true}
    ${'flanCode'} | ${true}  | ${false}
    ${'fval1'}  | ${true}  | ${true}
    ${'fvj1'}   | ${true}  | ${true}
    ${'json'}   | ${true}  | ${true}
    ${'jsonc'}  | ${true}  | ${true}
    ${'string'} | ${true}  | ${false}
  `('`$name` has `read` iff it reads, and `write` iff it writes', ({ name, read, write }) => {
    const format = getter(name);

    expect(typeof format._model_read === 'function').toBe(read);
    expect(typeof format._model_write === 'function').toBe(write);
    expect(format.parser === null)
      .toBe(!read || ['flanCode', 'string'].includes(name));
  });
});
