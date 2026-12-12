import { Fval1Parser } from '@this/codec-fval1';
import { FlanAstError } from '@this/error';
import { FlanAst, Import, Program, UniversalPrelude } from '@this/flan-ast';

/**
 * Reads FVAL1 text as an AST whose root is a `Program`.
 *
 * @param {string} text The text.
 * @returns {Program} The program.
 */
const readProgram = (text) =>
  /** @type {Program} */ (FlanAst.programFromValue(Fval1Parser.parseOne(text)));

/**
 * Gets the text of a `Program` AST whose body is a block of the given
 * declared names and result reference.
 *
 * @param {object} options The parts.
 * @param {string} [options.imports] The `imports` field's text, if any.
 * @param {Array<string>} [options.vars] The names its block declares.
 * @param {string} options.result The name its block's result refers to.
 * @returns {string} The text.
 */
const programText = ({ imports = '', vars = [], result }) => {
  const varsText = (vars.length === 0)
    ? ''
    : ', vars: [' + vars.map((n) =>
      `#core.flan.ast.VarDef@1 { name: @${n}, `
        + 'expr: #core.flan.ast.Literal@1 { value: 1 } }').join(', ') + ']';

  return '#core.flan.ast.Program@1 { '
    + (imports ? `imports: [${imports}], ` : '')
    + 'body: #core.flan.ast.Block@1 { statements: []' + varsText
    + `, result: #core.flan.ast.VarRef@1 { name: @${result} } } }`;
};

describe('UniversalPrelude', () => {
  test('names the bases, the data types\' classes, `Error`, `Function`, and '
    + '`intrinsics`', () => {
    expect(UniversalPrelude.CLASS_NAMES).toStrictEqual([
      'Any', 'Value', 'Object',
      'Array', 'Blob', 'Boolean', 'Float', 'Hash', 'Int', 'Message', 'Null',
      'Pickle', 'Quant', 'Record', 'String', 'Symbol', 'Undefined',
      'Error', 'Function'
    ]);
    expect(UniversalPrelude.NAMES).toStrictEqual(
      [...UniversalPrelude.CLASS_NAMES, 'intrinsics']);
    expect(Object.isFrozen(UniversalPrelude.CLASS_NAMES)).toBe(true);
    expect(Object.isFrozen(UniversalPrelude.NAMES)).toBe(true);
  });

  test('imports every class from `core:base`, and `intrinsics` from '
    + '`core:intrinsics`, without a span', () => {
    const [classes, intrinsics, ...rest] = UniversalPrelude.IMPORTS;

    expect(rest).toStrictEqual([]);
    expect(classes).toBeInstanceOf(Import);
    expect(classes.source).toBe('core:base');
    expect(classes.span).toBeNull();
    expect(classes.bindings).toStrictEqual(
      UniversalPrelude.CLASS_NAMES.map((name) => ({ key: name, name })));
    expect(intrinsics).toBeInstanceOf(Import);
    expect(intrinsics.source).toBe('core:intrinsics');
    expect(intrinsics.span).toBeNull();
    expect(intrinsics.bindings).toStrictEqual(
      [{ key: 'intrinsics', name: 'intrinsics' }]);
  });

  test.each`
    name              | expected
    ${'Int'}          | ${true}
    ${'Error'}        | ${true}
    ${'Any'}          | ${true}
    ${'intrinsics'}   | ${true}
    ${'OutputStream'} | ${false}
    ${'Iota'}         | ${false}
    ${'int'}          | ${false}
    ${'iota'}         | ${false}
  `('`has($name)` is $expected', ({ name, expected }) => {
    expect(UniversalPrelude.has(name)).toBe(expected);
  });

  describe('importsOfUsed()', () => {
    test('imports the used names, in the prelude\'s order, by source', () => {
      const [classes, intrinsics, ...rest] = UniversalPrelude.importsOfUsed(
        ['x', 'intrinsics', 'String', 'Int', 'OutputStream'], new Set());

      expect(rest).toStrictEqual([]);
      expect(classes.source).toBe('core:base');
      expect(classes.bindings).toStrictEqual([
        { key: 'Int', name: 'Int' }, { key: 'String', name: 'String' }]);
      expect(intrinsics.source).toBe('core:intrinsics');
      expect(intrinsics.bindings).toStrictEqual(
        [{ key: 'intrinsics', name: 'intrinsics' }]);
    });

    test('leaves out a name already declared', () => {
      const [imp, ...rest] = UniversalPrelude.importsOfUsed(
        ['String', 'Int', 'intrinsics'], new Set(['Int', 'intrinsics']));

      expect(rest).toStrictEqual([]);
      expect(imp.bindings).toStrictEqual([{ key: 'String', name: 'String' }]);
    });

    test('is empty when it would bind no name', () => {
      expect(UniversalPrelude.importsOfUsed(['x'], new Set()))
        .toStrictEqual([]);
      expect(UniversalPrelude.importsOfUsed(['Int'], new Set(['Int'])))
        .toStrictEqual([]);
    });
  });
});

describe('the universal prelude in a program read from data', () => {
  test('supplies the imports the body uses free', () => {
    const program = readProgram(programText({ result: 'Float' }));

    expect(program.imports.map((i) => [i.source, i.bindings])).toStrictEqual(
      [['core:base', [{ key: 'Float', name: 'Float' }]]]);
  });

  test('supplies none when the body uses none', () => {
    const program = readProgram(programText({ vars: ['a'], result: 'a' }));

    expect(program.imports).toStrictEqual([]);
  });

  test('supplies none the program\'s own imports declare', () => {
    const program = readProgram(programText({
      imports: '#core.flan.ast.Import@1 { source: "core:base", '
        + 'bindings: [{ key: @Float, name: @Float }] }',
      result: 'Float'
    }));

    expect(program.imports.length).toBe(1);
    expect(program.imports[0].bindings).toStrictEqual(
      [{ key: 'Float', name: 'Float' }]);
  });

  test('is an error for a declaration of one of its names at the top', () => {
    expect(() => readProgram(programText({ vars: ['Float'], result: 'Float' })))
      .toThrow(new FlanAstError('At `body`: Cannot declare `Float` twice.'));
  });

  test('is an error for a declaration of a name the program imports', () => {
    expect(() => readProgram(programText({
      imports: '#core.flan.ast.Import@1 { source: "cap:", '
        + 'bindings: [{ key: @stdout, name: @stdout }] }',
      vars: ['stdout'],
      result: 'stdout'
    }))).toThrow(new FlanAstError('At `body`: Cannot declare `stdout` twice.'));
  });

  test('allows a function body (not a top-level program\'s) to bind one', () => {
    const program = readProgram('#core.flan.ast.Program@1 { '
      + 'body: #core.flan.ast.Function@1 { params: [{ name: @Int, '
      + 'kind: @required }], expr: #core.flan.ast.VarRef@1 { name: @Int } } }');

    expect(program.imports).toStrictEqual([]);
  });
});
