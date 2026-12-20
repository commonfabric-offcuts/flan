import { FabricInt, FabricRecord } from '@this/data-model';
import { FlanAstError } from '@this/error';
import {
  Block, Call, Function as FunctionNode, OptionalGuard, Program, VarRef
} from '@this/flan-ast';
import { FlanParser, VatMains } from '@this/flan-parse';

/**
 * Gets the function an init function which binds a program's free names
 * calls: the one whose declared keyword arguments they are.
 *
 * @param {*} init The init function.
 * @returns {*} The function it calls.
 */
const boundOf = (init) => init.expr.target;

describe('VatMains.programOf()', () => {
  test('a program without `main` gives an init function of the grant, binding its free names', () => {
    const program = FlanParser.parseProgram('=> a + b');
    const init    = /** @type {*} */ (VatMains.programOf(program).body);
    const bound   = boundOf(init);

    expect(init).toBeInstanceOf(FunctionNode);
    expect(init.args.map((a) => [a.argKind, a.name]))
      .toStrictEqual([['opt', 'vat grant']]);
    expect(init.expr).toBeInstanceOf(Call);
    expect(init.expr.staticMessage).toBeNull();
    expect(init.expr.name).toBe('op ()');
    expect(bound).toBeInstanceOf(FunctionNode);
    expect(bound.args.map((a) => [a.argKind, a.name, a.key]))
      .toStrictEqual([
        ['keyword', 'a', 'a'], ['keyword', 'b', 'b'],
        ['keywordRest', 'vat rest', null]
      ]);
    expect(bound.expr).toBe(program.body);
  });

  test('a program with `main` gives an init function of any arguments, calling `main` with them', () => {
    const init = /** @type {*} */ (VatMains.programOf(
      FlanParser.parseProgram('const x = 1\nfn main(y) => x + y')).body);

    expect(init).toBeInstanceOf(FunctionNode);
    expect(init.args.map((a) => [a.argKind, a.name])).toStrictEqual(
      [['rest', 'vat args'], ['keywordRest', 'vat keywords']]);
    expect(init.expr).toBeInstanceOf(Block);
    expect(init.expr.result).toBeInstanceOf(Call);
    expect(init.expr.result.target.name).toBe('main');
    expect(init.expr.result.message.args[1].name).toBe('vat args');
    expect(init.expr.result.message.args[2].name).toBe('vat keywords');
  });

  test('the names it adds avoid the program\'s', () => {
    const init = /** @type {*} */ (VatMains.programOf(FlanParser.parseProgram(
      'const #ident("vat args") = 1\nfn main() => #ident("vat args")'))
      .body);

    expect(init.args.map((a) => a.name))
      .toStrictEqual(['vat args 2', 'vat keywords']);
  });

  test('a program with `main` and a result of its own is an error', () => {
    expect(() => VatMains.programOf(
      FlanParser.parseProgram('fn main() :: Int => 1\n=> 2')))
      .toThrow(FlanAstError);
  });

  describe('a top-level program', () => {
    /**
     * Gets the parts of a top-level program's init function: the function of
     * the writing keys, the function of the free names, and the block which
     * makes the face.
     *
     * @param {string} text The program's text.
     * @param {?string} [item] The name of the value it runs against.
     * @returns {*} The parts.
     */
    const partsOf = (text, item = null) => {
      const program = VatMains.programOf(
        FlanParser.parseTopLevelProgram(text, null, item));
      const init    = /** @type {*} */ (program.body);
      const writing = init.expr.target;
      const bound   = writing.expr.target;

      return { program, init, writing, bound, face: bound.expr };
    };

    test('gives an init function of the grant, taking `resultFile`, `format`, and `print`', () => {
      const { init, writing, bound } = partsOf('it; it + x', 'it');

      expect(init).toBeInstanceOf(FunctionNode);
      expect(init.args.map((a) => [a.argKind, a.name]))
        .toStrictEqual([['opt', 'vat grant']]);
      expect(writing.args.map((a) => [a.argKind, a.key ?? null]))
        .toStrictEqual([['keyword', 'resultFile'], ['keyword', 'format'],
          ['optKeyword', 'print'], ['keywordRest', null]]);
      expect(bound.args.map((a) => [a.argKind, a.name])).toStrictEqual(
        [['keyword', 'x'], ['keywordRest', 'vat rest 2']]);
    });

    test('gives a face of a class with one method, `run`', () => {
      const { face } = partsOf('it', 'it');
      const cls      = face.funcs.find((f) => (f.kind === 'class'));

      expect(face).toBeInstanceOf(Block);
      expect(cls.name).toBe('VatFace');
      expect(face.result.kind).toBe('call');
    });

    test('imports `Object`, which the face\'s class extends', () => {
      const { program } = partsOf('1');

      expect(program.imports.map((i) => [i.source, i.bindings]))
        .toStrictEqual([['core:base', [{ key: 'Object', name: 'Object' }]]]);
    });

    test('its names avoid the program\'s', () => {
      const { writing } = partsOf('vatResultFile', 'vatResultFile');

      expect(writing.args[0].name).toBe('vatResultFile2');
    });

    test.each([
      ['a `VarRef`', VarRef.of('Int')],
      ['an `OptionalGuard`', OptionalGuard.of(VarRef.of('Int'))]
    ])('does not treat a top-level `Function` with a `resultGuard` as top-level: %s', (label_unused, guard) => {
      const parsed  = FlanParser.parseTopLevelProgram('1');
      const func    = /** @type {FunctionNode} */ (parsed.body);
      const guarded = Program.of([], FunctionNode.of(null, func.args, func.expr,
        null, null, true, false, guard));
      const out     = VatMains.programOf(guarded);

      // Not wrapped as a top-level `VatFace` program: no `Object` import added.
      expect(out.imports).toStrictEqual([]);
    });

    test('puts the program\'s own function in the face\'s block as it is', () => {
      const text     = 'fn f() => 1; f()';
      const topLevel = FlanParser.parseTopLevelProgram(text).body;
      const { init, writing, bound, face } = partsOf(text);
      const [body, emit] = face.vars.map((v) => v.expr);

      expect(body).toStrictEqual(topLevel);
      expect(body.span).not.toBeNull();

      // The desugaring's own functions are none of the program's text.
      for (const fn of [init, writing, bound, emit]) {
        expect(fn).toBeInstanceOf(FunctionNode);
        expect(fn.span).toBeNull();
      }
    });
  });
});

describe('FlanParser.parseImports()', () => {
  test('parses import statements alone', () => {
    const imports = FlanParser.parseImports(
      'import { json } from core:dataFormats\nimport base from core:base');

    expect(imports.map((i) => i.source))
      .toStrictEqual(['core:dataFormats', 'core:base']);
  });

  test('refuses anything else', () => {
    expect(() => FlanParser.parseImports('import base from core:base\n1'))
      .toThrow();
  });
});

describe('VatMains.grantErrorElseNull()', () => {
  /**
   * Makes a grant with an entry for each of the given names.
   *
   * @param {...string} names The names.
   * @returns {FabricRecord} The grant.
   */
  const grantOf = (...names) =>
    new FabricRecord(names.map((n) => [n, new FabricInt(1n)]));

  /**
   * Gets the problem of a grant, as its name and facts.
   *
   * @param {*} program The program.
   * @param {*} grant The grant, or `null` for none.
   * @returns {?[string, *]} The problem, or `null` if the grant fits.
   */
  const problemOf = (program, grant) => {
    const problem = VatMains.grantErrorElseNull(program, grant)?.problem;

    return problem ? [problem.name, problem.facts] : null;
  };

  test.each([
    ['every name', '=> a + b', grantOf('a', 'b')],
    ['other names too', '=> a', grantOf('a', 'b')],
    ['nothing, for a program with no free names', '=> 1', null],
    ['anything, for a program with `main`', 'fn main(x) => x', new FabricInt(1n)]
  ])('is `null` for a grant of %s', (label_unused, text, grant) => {
    expect(problemOf(FlanParser.parseProgram(text), grant)).toBeNull();
  });

  test('reports the first name missing, in the order the program uses them', () => {
    const program = FlanParser.parseProgram('=> [c, a, b]');

    expect(problemOf(program, grantOf('c')))
      .toEqual(['GrantNameMissing', { name: 'a' }]);
    expect(problemOf(program, null))
      .toEqual(['GrantNameMissing', { name: 'c' }]);
  });

  test('reports a grant which is not a record, whatever the program uses', () => {
    expect(problemOf(FlanParser.parseProgram('=> 1'), new FabricInt(1n)))
      .toEqual(['PartWrongClass',
        { part: 'the vat\'s grant', expected: ['Record'], className: 'Int' }]);
  });

  test.each([
    ['a', [], 'GrantNameMissing', 'resultFile'],
    ['a', ['a', 'resultFile'], 'GrantNameMissing', 'format'],
    ['a', ['format', 'resultFile'], 'GrantNameMissing', 'a'],
    ['format', ['format', 'resultFile'], 'GrantNameTaken', 'format'],
    ['print', ['format', 'resultFile'], 'GrantNameTaken', 'print']
  ])('for the top-level program `%s`, with a grant of %j, reports %s of `%s`',
    (text, names, problem, name) => {
      expect(problemOf(
        FlanParser.parseTopLevelProgram(text), grantOf(...names)))
        .toEqual([problem, { name }]);
    });

  test('is `null` for a top-level program\'s grant without `print`', () => {
    expect(problemOf(FlanParser.parseTopLevelProgram('a'),
      grantOf('a', 'format', 'resultFile'))).toBeNull();
  });
});
