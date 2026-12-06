import { FabricRecord, StandardImports, Vat } from '@this/flan';

import { CommandLinePrelude } from '#x/CommandLinePrelude';

/**
 * Gets a source's record from a vat, which must have it.
 *
 * @param {Vat} vat The vat.
 * @param {string} source The source.
 * @returns {FabricRecord} The record.
 */
function sourceOf(vat, source) {
  return /** @type {FabricRecord} */ (
    vat.importSources.recordElseNull(source));
}

/**
 * Makes a vat with every capability a command-line run gives it.
 *
 * @returns {Vat} The vat.
 */
function fullVat() {
  const sink = {
    printStr:   () => { /* Nothing to print. */ },
    printValue: () => { /* Nothing to print. */ },
    writeBytes: () => { /* Nothing to write. */ }
  };

  return new Vat(StandardImports.of({
    stdout: sink,
    stderr: sink,
    exit:   true,
    env:    { A: 'b' },
    argv:   ['x'],
    args:   []
  }));
}

describe('.NAMESPACES', () => {
  test('is the `core:` namespaces, by name', () => {
    expect(CommandLinePrelude.NAMESPACES)
      .toStrictEqual(['base', 'dataFormats', 'intrinsics', 'tty']);
  });
});

describe('bindingsOf()', () => {
  test('binds each of the vat\'s `cap:` bindings, as `cap:` binds it', () => {
    const vat      = fullVat();
    const bindings = CommandLinePrelude.bindingsOf(vat);
    const cap      = sourceOf(vat, Vat.CAP_SOURCE);

    for (const [name, value] of cap.entries()) {
      expect(bindings.get(name)).toBe(value);
    }

    for (const name of ['stdout', 'stderr', 'exit', 'iota', 'terminal',
      'args', 'argv', 'env']) {
      expect(bindings.has(name)).toBe(true);
    }
  });

  test('binds only the `cap:` names the vat has', () => {
    const bindings =
      CommandLinePrelude.bindingsOf(new Vat(StandardImports.of()));

    expect(bindings.has('stdout')).toBe(false);
    expect(bindings.has('args')).toBe(false);
    expect(bindings.has('iota')).toBe(true);
    expect(bindings.has('terminal')).toBe(true);
    expect(CommandLinePrelude.bindingsOf(new Vat()).has('terminal'))
      .toBe(false);
  });

  test('binds each `core:` namespace, as the naked `core:` binds it', () => {
    const vat      = fullVat();
    const bindings = CommandLinePrelude.bindingsOf(vat);
    const core     = sourceOf(vat, 'core:');

    for (const name of CommandLinePrelude.NAMESPACES) {
      const value = bindings.get(name);

      expect(value).toBeInstanceOf(FabricRecord);
      expect(value).toBe(core.getElseNull(name));
    }
  });

  test('binds nothing else', () => {
    const vat      = fullVat();
    const cap      = sourceOf(vat, Vat.CAP_SOURCE);
    const expected = new Set([...cap.keys(), ...CommandLinePrelude.NAMESPACES]);

    expect(new Set(CommandLinePrelude.bindingsOf(vat).keys()))
      .toStrictEqual(expected);
  });
});

describe('environmentOf()', () => {
  test('is the vat\'s global environment with the bindings', () => {
    const vat = fullVat();
    const env = CommandLinePrelude.environmentOf(vat);

    for (const [name, value] of CommandLinePrelude.bindingsOf(vat)) {
      expect(env.lookup(name)).toBe(value);
    }

    expect(env.iotaFactory).toBe(vat.globalEnvironment.iotaFactory);
    expect(vat.globalEnvironment.names).toStrictEqual([]);
  });
});

describe('environmentOf(vat, names)', () => {
  test('binds just the given names the prelude has', () => {
    const vat = fullVat();
    const env = CommandLinePrelude.environmentOf(vat,
      ['stdout', 'nope', 'tty', 'it']);

    expect(env.names).toStrictEqual(['stdout', 'tty']);
    expect(env.lookup('stdout'))
      .toBe(CommandLinePrelude.bindingsOf(vat).get('stdout'));
  });

  test('binds nothing given no names', () => {
    expect(CommandLinePrelude.environmentOf(fullVat(), []).names)
      .toStrictEqual([]);
  });
});
