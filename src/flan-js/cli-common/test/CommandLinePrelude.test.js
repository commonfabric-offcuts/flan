import { FreeVariables } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

import { CommandLinePrelude } from '#x/CommandLinePrelude';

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

describe('.IMPORTS', () => {
  test('imports the namespaces, without spans, and nothing else', () => {
    const prelude = CommandLinePrelude.IMPORTS;

    expect(Object.isFrozen(prelude)).toBe(true);
    expect(prelude.map((i) => [i.source, i.namespace])).toStrictEqual(
      CommandLinePrelude.NAMESPACES.map(([name, source]) => [source, name]));

    for (const node of prelude) {
      expect(node.span).toBeNull();
      expect(node.bindings).toStrictEqual([]);
    }
  });

  test('gives a parse what a command-line program has', () => {
    const program = FlanParser.parseEvalProgram(
      'stdout.printStr(dataFormats.json.name)', null,
      [...CommandLinePrelude.IMPORTS]);

    expect(program.imports.map((i) => [i.source, i.bindings]))
      .toStrictEqual([
        ['core:dataFormats', [{ key: 'json', name: 'dataFormats.json' }]]
      ]);

    // A name of the vat's grant is free, which the program takes its grant
    // through.
    expect(FreeVariables.of(program)).toStrictEqual(['stdout']);
  });
});

describe('.TEXT', () => {
  test('is the import statements of the namespaces, as `.IMPORTS` imports them', () => {
    const parsed = FlanParser.parseImports(CommandLinePrelude.TEXT, 'prelude');

    expect(parsed.map((i) => [i.source, i.namespace, i.bindings]))
      .toStrictEqual(CommandLinePrelude.IMPORTS.map(
        (i) => [i.source, i.namespace, i.bindings]));
  });
});
