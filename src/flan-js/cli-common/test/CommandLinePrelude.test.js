import {
  FlanParser, ImportSources, StandardImports, Vat
} from '@this/flan';

import { CommandLinePrelude } from '#x/CommandLinePrelude';

/**
 * Makes the import resolution of a command-line run, with every capability
 * one gives (a file opener included).
 *
 * @returns {ImportSources} The resolution.
 */
function fullImports() {
  const sink = {
    printStr:   () => { /* Nothing to print. */ },
    printValue: () => { /* Nothing to print. */ },
    writeBytes: () => { /* Nothing to write. */ }
  };

  return StandardImports.of({
    stdout:     sink,
    stderr:     sink,
    exit:       true,
    env:        { A: 'b' },
    argv:       ['x'],
    args:       [],
    fileSystem: { openSource: () => null, openOutput: () => null }
  });
}

describe('.NAMESPACES', () => {
  test('is the `core:` namespaces, by name, with their sources', () => {
    expect(CommandLinePrelude.NAMESPACES).toStrictEqual([
      ['base', 'core:base'],
      ['dataFormats', 'core:dataFormats'],
      ['errors', 'core:errors'],
      ['implementation', 'core:implementation'],
      ['tty', 'core:tty']
    ]);
    expect(Object.isFrozen(CommandLinePrelude.NAMESPACES)).toBe(true);
  });
});

describe('importsOf()', () => {
  test('imports every name of the vat\'s `cap:`, `intrinsics`, then the namespaces', () => {
    const imports = fullImports();
    const prelude = CommandLinePrelude.importsOf(imports);
    const vat     = new Vat(imports);
    const cap     = vat.importSources.recordElseNull(Vat.CAP_SOURCE);

    expect(prelude.map((i) => [i.source, i.namespace])).toStrictEqual([
      ['cap:', null],
      ['core:intrinsics', null],
      ['core:base', 'base'],
      ['core:dataFormats', 'dataFormats'],
      ['core:errors', 'errors'],
      ['core:implementation', 'implementation'],
      ['core:tty', 'tty']
    ]);
    expect(prelude[0].bindings.map((b) => b.name))
      .toStrictEqual([...(cap?.keys() ?? [])]);
    expect(prelude[0].bindings.every((b) => b.key === b.name)).toBe(true);
    expect(prelude[1].bindings)
      .toStrictEqual([{ key: 'intrinsics', name: 'intrinsics' }]);

    for (const node of prelude) {
      expect(node.span).toBeNull();
    }

    for (const node of prelude.slice(2)) {
      expect(node.bindings).toStrictEqual([]);
    }
  });

  test('imports only the `cap:` names a vat would have', () => {
    const names = CommandLinePrelude.importsOf(StandardImports.of())[0]
      .bindings.map((b) => b.name);

    expect(names).toStrictEqual(
      Vat.capNamesOf(StandardImports.of()));
    expect(names).toContain('iota');
    expect(names).not.toContain('fileSystem');
  });

  test('has no `cap:` import for a resolution whose vats would have none', () => {
    // A vat always makes `iota`, so its `cap:` is never empty: the first
    // import is always `cap:`'s.
    const prelude = CommandLinePrelude.importsOf(ImportSources.CORE);

    expect(prelude[0].source).toBe('cap:');
    expect(prelude[0].bindings.map((b) => b.name)).toStrictEqual(['iota']);
  });

  test('gives a parse what a command-line program has', () => {
    const prelude = CommandLinePrelude.importsOf(fullImports());
    const program = FlanParser.parseEvalProgram(
      'stdout.printStr(dataFormats.json.name)', null, prelude);

    expect(program.imports.map((i) => [i.source, i.bindings]))
      .toStrictEqual([
        ['cap:', [{ key: 'stdout', name: 'stdout' }]],
        ['core:dataFormats', [{ key: 'json', name: 'dataFormats.json' }]]
      ]);
  });
});
