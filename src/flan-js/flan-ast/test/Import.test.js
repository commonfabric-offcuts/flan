import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricArray, FabricPickle, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanAstError } from '@this/error';
import {
  Arg, Block, FlanAst, FreeVariables, Function as FunctionNode, Import, Literal,
  Program, VarRef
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

  test('is the pickle its type names, as a value', () => {
    const node = importOf('cap:', 'stdout');

    expect(node).toBeInstanceOf(FabricPickle);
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
    ${'a_b:_c9'}
    ${'core:a.b'}
    ${'project:parser.tokenizer'}
    ${'this:if._c9.class'}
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
    ${'core:a.'}
    ${'core:.a'}
    ${'core:a..b'}
    ${'core:a.1'}
    ${'core:a.b\n'}
    ${'a.b:c'}
    ${'project:a$b'}
    ${'a$:b'}
    ${'project:'}
    ${'this:'}
    ${''}
  `('throws for the source $source', ({ source }) => {
    expect(Import.isSource(source)).toBe(false);
    expect(() => importOf(source, 'x')).toThrow(FlanArgError);
  });

  test.each`
    what                  | bindings
    ${'no bindings'}      | ${[]}
    ${'a name twice'}     | ${[{ key: 'a', name: 'x' }, { key: 'b', name: 'x' }]}
    ${'a key not string'} | ${[{ key: 1, name: 'x' }]}
    ${'not an array'}     | ${'x'}
  `('throws for $what', ({ bindings }) => {
    expect(() => Import.of('core:', bindings)).toThrow(FlanArgError);
  });

  test('allows one key bound under two names', () => {
    const node = Import.of('core:base',
      [{ key: 'Any', name: 'a' }, { key: 'Any', name: 'b' }]);

    expect(node.bindings.length).toBe(2);
  });
});

describe('Program', () => {
  test('holds its imports and body, both in its value', () => {
    const imp     = importOf('cap:', 'stdout');
    const program = Program.of([imp], VarRef.of('stdout'));

    expect(program.kind).toBe('program');
    expect(program.imports).toStrictEqual([imp]);
    expect(program.importedNames).toStrictEqual(['stdout']);
    expect(program.body).toStrictEqual(VarRef.of('stdout'));
    expect(program.tag.string).toBe('core.flan.ast.Program@1');
    expect([...(/** @type {FabricRecord} */ (program.payload)).keys()])
      .toStrictEqual(['body', 'imports']);
  });

  test('has no `imports` field without imports', () => {
    const program = Program.of([], Literal.of(new FabricString('x')));

    expect(program.imports).toStrictEqual([]);
    expect([...(/** @type {FabricRecord} */ (program.payload)).keys()])
      .toStrictEqual(['body']);
  });

  test('takes a function as its body, as a top-level program\'s', () => {
    const func = FunctionNode.of(null, [Arg.of('it', 'required')],
      VarRef.of('it'));

    expect(Program.of([], func).body).toBe(func);
  });

  test('is not an expression', () => {
    expect(FlanAst.isExpression(Program.of([], VarRef.of('a')))).toBe(false);
  });

  test('throws for two imports of one name', () => {
    expect(() => Program.of([importOf('cap:', 'a'), importOf('core:', 'a')],
      VarRef.of('a'))).toThrow(FlanArgError);
  });

  test.each`
    what                    | imports                  | body
    ${'a non-import'}       | ${[VarRef.of('a')]}      | ${VarRef.of('a')}
    ${'a non-array'}        | ${null}                  | ${VarRef.of('a')}
    ${'no body'}            | ${[]}                    | ${null}
    ${'a program as body'}  | ${[]}                    | ${Program.of([], VarRef.of('a'))}
  `('throws for $what', ({ imports, body }) => {
    expect(() => Program.of(imports, body)).toThrow(FlanArgError);
  });

  test('is not taken where an expression is', () => {
    expect(() => Block.of([], /** @type {*} */ (Program.of([], VarRef.of('a')))))
      .toThrow(FlanArgError);
  });

  test('keeps its imports through `withoutSpans()`', () => {
    const program = Program.of(
      [Import.of('cap:', [{ key: 'a', name: 'a' }], { start: 0 })],
      VarRef.of('a', { start: 1 }), { start: 0 });
    const bare    = FlanAst.withoutSpans(program);

    expect(bare.span).toBeNull();
    expect(bare.imports[0].span).toBeNull();
    expect(bare.imports[0].source).toBe('cap:');
    expect(bare.body.span).toBeNull();
  });

  test('takes a path through `withPath()`', () => {
    const program = Program.of([], VarRef.of('a'), { start: 0, length: 1 });

    expect(FlanAst.withPath(program, 'x.flan').span)
      .toStrictEqual({ start: 0, length: 1, path: 'x.flan' });
  });
});

describe('FreeVariables with imports', () => {
  test('counts imported names as bound in the body', () => {
    const program = Program.of([importOf('cap:', 'a', 'c')],
      Block.of([VarRef.of('a'), VarRef.of('b')], VarRef.of('c')));

    expect(FreeVariables.of(program)).toStrictEqual(['b']);
  });

  test('lets a function body\'s arguments hide an import', () => {
    const program = Program.of([importOf('cap:', 'it')],
      FunctionNode.of(null, [Arg.of('x', 'required')],
        Block.of([VarRef.of('it'), VarRef.of('x'), VarRef.of('y')])));

    expect(FreeVariables.of(program)).toStrictEqual(['y']);
  });

  test('gives none for an import itself', () => {
    expect(FreeVariables.of(importOf('cap:', 'a'))).toStrictEqual([]);
  });
});

describe('reading an AST with imports', () => {
  const IMPORT = '#core.flan.ast.Import@1 { source: "cap:", '
    + 'bindings: [{ key: @stdout, name: @out }] }';
  const BODY   = '#core.flan.ast.VarRef@1 { name: @out }';

  test('reads a program\'s imports', () => {
    const node = read('#core.flan.ast.Program@1 { imports: [' + IMPORT + '], '
      + 'body: ' + BODY + ' }');

    expect(node).toBeInstanceOf(Program);
    expect(node.imports[0].source).toBe('cap:');
    expect(node.imports[0].bindings).toStrictEqual(
      [{ key: 'stdout', name: 'out' }]);
    expect(node.body).toBeInstanceOf(VarRef);
  });

  test('reads a program with a function body and no imports', () => {
    const node = read('#core.flan.ast.Program@1 { body: '
      + '#core.flan.ast.Function@1 { args: [], expr: ' + BODY + ' } }');

    expect(node.imports).toStrictEqual([]);
    expect(node.body).toBeInstanceOf(FunctionNode);
  });

  test.each`
    what                       | text
    ${'a program as a statement'} | ${'#core.flan.ast.Block@1 { statements: [#core.flan.ast.Program@1 { body: ' + BODY + ' }] }'}
    ${'a program as a body'}   | ${'#core.flan.ast.Program@1 { body: #core.flan.ast.Program@1 { body: ' + BODY + ' } }'}
    ${'a block with imports'}  | ${'#core.flan.ast.Block@1 { imports: [' + IMPORT + '], statements: [] }'}
    ${'no body'}               | ${'#core.flan.ast.Program@1 { imports: [' + IMPORT + '] }'}
    ${'a statement body'}      | ${'#core.flan.ast.Program@1 { body: #core.flan.ast.VarSet@1 { name: @a, expr: ' + BODY + ' } }'}
    ${'an empty `imports`'}    | ${'#core.flan.ast.Program@1 { imports: [], body: ' + BODY + ' }'}
    ${'a non-import'}          | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.VarRef@1 { name: @x }], body: ' + BODY + ' }'}
    ${'a bad source'}          | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap", bindings: [{ key: @a, name: @a }] }], body: ' + BODY + ' }'}
    ${'a symbol source'}       | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: @"cap:", bindings: [{ key: @a, name: @a }] }], body: ' + BODY + ' }'}
    ${'no bindings'}           | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [] }], body: ' + BODY + ' }'}
    ${'a binding not a record'} | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [@a] }], body: ' + BODY + ' }'}
    ${'a binding with no key'} | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [{ name: @a }] }], body: ' + BODY + ' }'}
    ${'a binding field more'}  | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [{ key: @a, name: @a, as: @b }] }], body: ' + BODY + ' }'}
    ${'a name twice'}          | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", bindings: [{ key: @a, name: @a }, { key: @b, name: @a }] }], body: ' + BODY + ' }'}
    ${'a name in two imports'} | ${'#core.flan.ast.Program@1 { imports: [' + IMPORT + ', ' + IMPORT + '], body: ' + BODY + ' }'}
    ${'an import as a statement'} | ${'#core.flan.ast.Block@1 { statements: [' + IMPORT + '] }'}
  `('throws for $what', ({ text }) => {
    expect(() => read(text)).toThrow(FlanAstError);
  });

  test.each`
    what                       | text | message
    ${'a nested program'}      | ${'#core.flan.ast.Block@1 { statements: [], result: #core.flan.ast.Program@1 { body: ' + BODY + ' } }'} | ${'At `result`: Expected an expression; got a `Program`.'}
    ${'a block with imports'}  | ${'#core.flan.ast.Block@1 { imports: [' + IMPORT + '], statements: [] }'} | ${'At the root: Unexpected field `imports` in a `Block`.'}
    ${'a name in two imports'} | ${'#core.flan.ast.Program@1 { imports: [' + IMPORT + ', ' + IMPORT + '], body: ' + BODY + ' }'} | ${'At `imports[1]`: Cannot declare `out` twice.'}
  `('gives the place where $what is wrong', ({ text, message }) => {
    expect(() => read(text)).toThrow(message);
  });

  test('reads back what a node is as a value', () => {
    const program = Program.of(
      [Import.of('core:base', [{ key: 'Function', name: 'F' }])],
      VarRef.of('F'));

    expect(FlanAst.fromValue(program)).toStrictEqual(program);
  });
});

describe('reading a program\'s AST', () => {
  const BODY = '#core.flan.ast.VarRef@1 { name: @a }';

  test('reads a `Program`', () => {
    const node = FlanAst.programFromValue(
      Fval1Parser.parseOne('#core.flan.ast.Program@1 { body: ' + BODY + ' }'));

    expect(node).toBeInstanceOf(Program);
  });

  test.each`
    what              | text                                                  | message
    ${'a bare block'} | ${'#core.flan.ast.Block@1 { statements: [] }'}        | ${'At the root: Expected a `Program`; got a `Block`.'}
    ${'an expression'} | ${BODY}                                              | ${'At the root: Expected a `Program`; got a `VarRef`.'}
  `('throws for $what', ({ text, message }) => {
    expect(() => FlanAst.programFromValue(Fval1Parser.parseOne(text)))
      .toThrow(message);
  });

  test('is not read as an expression', () => {
    expect(() => FlanAst.expressionFromValue(Fval1Parser.parseOne(
      '#core.flan.ast.Program@1 { body: ' + BODY + ' }')))
      .toThrow('At the root: Expected an expression; got a `Program`.');
  });
});

describe('namespace imports', () => {
  const NS_IMPORT = '#core.flan.ast.Import@1 { source: "core:base", '
    + 'namespace: @ns, bindings: [{ key: @Function, name: @"ns.Function" }] }';

  test('holds its namespace and its bindings, possibly none', () => {
    const empty = Import.namespaceOf('core:tty', 'ns');
    const some  = Import.namespaceOf('core:base', 'ns',
      [{ key: 'Function', name: 'ns.Function' }]);

    expect(empty.namespace).toBe('ns');
    expect(empty.bindings).toStrictEqual([]);
    expect(/** @type {FabricRecord} */ (empty.payload).getElseNull('bindings'))
      .toBeNull();
    expect(some.bindings).toStrictEqual(
      [{ key: 'Function', name: 'ns.Function' }]);
    expect(Import.of('cap:', [{ key: 'a', name: 'a' }]).namespace).toBeNull();
  });

  test('is a value which reads back as itself', () => {
    const program = Program.of(
      [Import.namespaceOf('core:base', 'ns',
        [{ key: 'Function', name: 'ns.Function' }])],
      VarRef.of('ns.Function'));

    expect(FlanAst.fromValue(program)).toStrictEqual(program);
    expect(FlanAst.withoutSpans(program)).toStrictEqual(program);
  });

  test('binds its references\' names, not the namespace\'s', () => {
    const program = Program.of(
      [Import.namespaceOf('core:base', 'ns',
        [{ key: 'Function', name: 'ns.Function' }])],
      VarRef.of('ns.Function'));

    expect(program.importedNames).toStrictEqual(['ns.Function']);
    expect(FreeVariables.of(program)).toStrictEqual([]);
  });

  test('throws for a program declaring a name twice, namespaces included', () => {
    expect(() => Program.of(
      [Import.namespaceOf('core:base', 'a'), importOf('cap:', 'a')],
      VarRef.of('x'))).toThrow(FlanArgError);
    expect(() => Import.namespaceOf('core:base', /** @type {*} */ (1)))
      .toThrow(FlanArgError);
  });

  test('reads one from data', () => {
    const node = read('#core.flan.ast.Program@1 { imports: [' + NS_IMPORT
      + '], body: #core.flan.ast.VarRef@1 { name: @"ns.Function" } }');

    expect(node.imports[0].namespace).toBe('ns');
  });

  test('reads one with no `bindings` as binding nothing, so unused', () => {
    expect(() => read('#core.flan.ast.Program@1 { imports: [' + NS_IMPORT
      + ', #core.flan.ast.Import@1 { source: "core:tty", namespace: @t }], '
      + 'body: #core.flan.ast.VarRef@1 { name: @"ns.Function" } }'))
      .toThrow('At `imports[1]`: Unused import `t`: use it, or remove it.');
  });

  test.each`
    what                        | text | message
    ${'no bindings and no namespace'} | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap:" }], body: #core.flan.ast.VarRef@1 { name: @x } }'} | ${'At `imports[0]`: Missing field `bindings` of an `Import`.'}
    ${'a namespace as a value'}   | ${'#core.flan.ast.Program@1 { imports: [' + NS_IMPORT + '], body: #core.flan.ast.VarRef@1 { name: @ns } }'} | ${'At `body`: Cannot use namespace `ns` as a value; name one of its bindings, `ns.<name>`.'}
    ${'a namespace named twice'}  | ${'#core.flan.ast.Program@1 { imports: [' + NS_IMPORT + ', ' + NS_IMPORT + '], body: #core.flan.ast.VarRef@1 { name: @x } }'} | ${'At `imports[1]`: Cannot declare `ns` twice.'}
    ${'a namespace not a symbol'} | ${'#core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "cap:", namespace: "ns" }], body: #core.flan.ast.VarRef@1 { name: @x } }'} | ${'At `imports[0].namespace`'}
  `('gives the place where $what is wrong', ({ text, message }) => {
    expect(() => read(text)).toThrow(FlanAstError);
    expect(() => read(text)).toThrow(message);
  });

  test('allows a reference to the namespace\'s name a nearer binding hides', () => {
    const node = read('#core.flan.ast.Program@1 { imports: [' + NS_IMPORT
      + '], body: #core.flan.ast.Function@1 { args: [#core.flan.ast.Arg@1 { name: '
      + '@ns, kind: @required }], expr: #core.flan.ast.VarRef@1 { name: @ns } } }');

    expect(node).toBeInstanceOf(Program);
  });
});
