import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricArray, FabricInstance, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanAstError } from '@this/error';
import {
  Block, FlanAst, FreeVariables, Function as FunctionNode, Import, Literal,
  VarDef, VarRef
} from '@this/flan-ast';

/**
 * Makes an import of the given names (each its own key) from a source.
 *
 * @param {string} source The source.
 * @param {...string} names The names.
 * @returns {Import} The import.
 */
const importOf = (source, ...names) =>
  Import.of(source, names.map((name) => ({ key: name, name })));

/**
 * Reads FVAL1 text as an AST.
 *
 * @param {string} text The text.
 * @returns {*} The node.
 */
const read = (text) => FlanAst.fromValue(Fval1Parser.parseOne(text));

describe('Import', () => {
  test('holds its source and bindings', () => {
    const node =
      Import.of('core:base', [{ key: 'Function', name: 'F' }], { start: 3 });

    expect(node.kind).toBe('import');
    expect(node.source).toBe('core:base');
    expect(node.bindings).toStrictEqual([{ key: 'Function', name: 'F' }]);
    expect(node.span).toStrictEqual({ start: 3 });
    expect(Object.isFrozen(node.bindings)).toBe(true);
  });

  test('is the instance its type names, as a value', () => {
    const node = importOf('cap:', 'stdout');

    expect(node).toBeInstanceOf(FabricInstance);
    expect(node.tag).toStrictEqual(new FabricSymbol('core.flan.ast.Import@1'));

    const payload = /** @type {FabricRecord} */ (node.payload);

    expect(payload.getElseNull('source')).toStrictEqual(
      new FabricString('cap:'));
    expect(payload.getElseNull('bindings')).toStrictEqual(
      new FabricArray([new FabricRecord([
        ['key',  new FabricSymbol('stdout')],
        ['name', new FabricSymbol('stdout')]
      ])]));
  });

  test.each`
    source
    ${'core:base'}
    ${'core:'}
    ${'cap:'}
    ${'a_b:$c9'}
  `('takes the source $source', ({ source }) => {
    expect(Import.isSource(source)).toBe(true);
    expect(importOf(source, 'x').source).toBe(source);
  });

  test.each`
    source
    ${'core'}
    ${':base'}
    ${'core:base:x'}
    ${'core: base'}
    ${'1x:'}
    ${'core:a.b'}
    ${''}
  `('rejects the source $source', ({ source }) => {
    expect(Import.isSource(source)).toBe(false);
    expect(() => importOf(source, 'x')).toThrow(FlanArgError);
  });

  test.each`
    what                  | bindings
    ${'no bindings'}      | ${[]}
    ${'a name twice'}     | ${[{ key: 'a', name: 'x' }, { key: 'b', name: 'x' }]}
    ${'a key not string'} | ${[{ key: 1, name: 'x' }]}
    ${'not an array'}     | ${'x'}
  `('rejects $what', ({ bindings }) => {
    expect(() => Import.of('core:', bindings)).toThrow(FlanArgError);
  });

  test('allows one key bound under two names', () => {
    const node = Import.of('core:base',
      [{ key: 'Base', name: 'a' }, { key: 'Base', name: 'b' }]);

    expect(node.bindings.length).toBe(2);
  });
});

describe('Block with imports', () => {
  test('holds them, and has them first in its value', () => {
    const imp   = importOf('cap:', 'stdout');
    const block = Block.of([], VarRef.of('stdout'), null, null, [], [], [imp]);

    expect(block.imports).toStrictEqual([imp]);
    expect([...(/** @type {FabricRecord} */ (block.payload)).keys()])
      .toContain('imports');
  });

  test('has no `imports` field without imports', () => {
    const block = Block.of([], Literal.of(new FabricString('x')));

    expect(block.imports).toStrictEqual([]);
    expect([...(/** @type {FabricRecord} */ (block.payload)).keys()])
      .not.toContain('imports');
  });

  test.each`
    what                           | imports                                          | vars
    ${'two imports of one name'}   | ${[importOf('cap:', 'a'), importOf('core:', 'a')]} | ${[]}
    ${'an import and a variable'}  | ${[importOf('cap:', 'a')]}                       | ${[VarDef.of('a', Literal.of(new FabricString('x')))]}
  `('rejects $what', ({ imports, vars }) => {
    expect(() => Block.of([], null, null, null, vars, [], imports))
      .toThrow(FlanArgError);
  });

  test('rejects imports which are not imports', () => {
    expect(() => Block.of([], null, null, null, [], [],
      // @ts-expect-error: a non-import, on purpose
      [VarRef.of('a')]))
      .toThrow(FlanArgError);
  });

  test('keeps its imports through `withoutSpans()`', () => {
    const block = Block.of([], VarRef.of('a'), { start: 0 }, null, [], [],
      [Import.of('cap:', [{ key: 'a', name: 'a' }], { start: 0 })]);
    const bare  = FlanAst.withoutSpans(block);

    expect(bare.imports[0].span).toBeNull();
    expect(bare.imports[0].source).toBe('cap:');
  });
});

describe('FreeVariables with imports', () => {
  test('counts imported names as bound in the block', () => {
    const block = Block.of([VarRef.of('a'), VarRef.of('b')], VarRef.of('c'),
      null, null, [], [], [importOf('cap:', 'a', 'c')]);

    expect(FreeVariables.of(block)).toStrictEqual(['b']);
  });

  test('gives none for an import itself', () => {
    expect(FreeVariables.of(importOf('cap:', 'a'))).toStrictEqual([]);
  });
});

describe('reading an AST with imports', () => {
  const IMPORT = '#core.flan.ast.Import@1 { source: "cap:", '
    + 'bindings: [{ key: @stdout, name: @out }] }';

  test('reads imports on the root block', () => {
    const node = read('#core.flan.ast.Block@1 { imports: [' + IMPORT + '], '
      + 'statements: [], result: #core.flan.ast.VarRef@1 { name: @out } }');

    expect(node.imports[0].source).toBe('cap:');
    expect(node.imports[0].bindings).toStrictEqual(
      [{ key: 'stdout', name: 'out' }]);
  });

  test('reads imports on the block of a root function', () => {
    const node = read('#core.flan.ast.Function@1 { params: [], '
      + 'expr: #core.flan.ast.Block@1 { imports: [' + IMPORT + '], '
      + 'statements: [] } }');

    expect(node).toBeInstanceOf(FunctionNode);
    expect(node.expr.imports.length).toBe(1);
  });

  test.each`
    what                       | text
    ${'a nested block'}        | ${'#core.flan.ast.Block@1 { statements: [#core.flan.ast.Block@1 { imports: [' + IMPORT + '], statements: [] }] }'}
    ${'a nested function'}     | ${'#core.flan.ast.Block@1 { statements: [#core.flan.ast.Function@1 { params: [], expr: #core.flan.ast.Block@1 { imports: [' + IMPORT + '], statements: [] } }] }'}
    ${'an empty `imports`'}    | ${'#core.flan.ast.Block@1 { imports: [], statements: [] }'}
    ${'a non-import'}          | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.VarRef@1 { name: @x }], statements: [] }'}
    ${'a bad source'}          | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.Import@1 { source: "cap", bindings: [{ key: @a, name: @a }] }], statements: [] }'}
    ${'a symbol source'}       | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.Import@1 { source: @"cap:", bindings: [{ key: @a, name: @a }] }], statements: [] }'}
    ${'no bindings'}           | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [] }], statements: [] }'}
    ${'a binding not a record'} | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [@a] }], statements: [] }'}
    ${'a binding with no key'} | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [{ name: @a }] }], statements: [] }'}
    ${'a binding field more'}  | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [{ key: @a, name: @a, as: @b }] }], statements: [] }'}
    ${'a name twice'}          | ${'#core.flan.ast.Block@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [{ key: @a, name: @a }, { key: @b, name: @a }] }], statements: [] }'}
    ${'an import and a var'}   | ${'#core.flan.ast.Block@1 { imports: [' + IMPORT + '], vars: [#core.flan.ast.VarDef@1 { name: @out, expr: #core.flan.ast.VarRef@1 { name: @x } }], statements: [] }'}
    ${'an import as a statement'} | ${'#core.flan.ast.Block@1 { statements: [' + IMPORT + '] }'}
  `('rejects $what', ({ text }) => {
    expect(() => read(text)).toThrow(FlanAstError);
  });

  test('says where imports may not be', () => {
    const text = '#core.flan.ast.Block@1 { statements: [#core.flan.ast.Block@1 '
      + '{ imports: [' + IMPORT + '], statements: [] }] }';

    expect(() => read(text)).toThrow(
      'At `statements[0].imports`: Cannot have `imports` except in the block '
      + 'at the top of a program.');
  });

  test('reads back what a node is as a value', () => {
    const block = Block.of([], null, null, null, [], [],
      [Import.of('core:base', [{ key: 'Function', name: 'F' }])]);

    expect(FlanAst.fromValue(block)).toStrictEqual(block);
  });
});
