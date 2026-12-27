import { FabricInt } from '@this/data-model';
import { FlanAstError } from '@this/error';
import {
  Block, Call, FreeVariables, Function as FunctionNode, OptionalGuard, Program,
  VarRef
} from '@this/flan-ast';
import { FlanParser, VatMains } from '@this/flan-parse';

describe('VatMains.programOf()', () => {
  test('a program without `main` gives an init function of no arguments, its names left free', () => {
    const program = FlanParser.parseProgram('=> a + b');
    const made    = VatMains.programOf(program);
    const init    = /** @type {*} */ (made.body);

    expect(init).toBeInstanceOf(FunctionNode);
    expect(init.args).toStrictEqual([]);
    expect(init.expr).toBe(program.body);
    expect(FreeVariables.of(made)).toStrictEqual(['a', 'b']);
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
     * Gets the parts of a top-level program's desugaring: the program, its
     * init function, and the block which makes the face.
     *
     * @param {string} text The program's text.
     * @param {?string} [item] The name of the value it runs against.
     * @returns {*} The parts.
     */
    const partsOf = (text, item = null) => {
      const program = VatMains.programOf(
        FlanParser.parseTopLevelProgram(text, null, item));
      const init    = /** @type {*} */ (program.body);

      return { program, init, face: init.expr };
    };

    test('gives an init function of `resultFile`, `format`, and `print`, its names left free', () => {
      const { program, init } = partsOf('it; it + x; format', 'it');

      expect(init).toBeInstanceOf(FunctionNode);
      expect(init.args.map((a) => [a.argKind, a.key]))
        .toStrictEqual([['keyword', 'resultFile'], ['keyword', 'format'],
          ['optKeyword', 'print']]);
      expect(FreeVariables.of(program)).toStrictEqual(['x', 'format']);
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
      const { init } = partsOf('vatResultFile', 'vatResultFile');

      expect(init.args[0].name).toBe('vatResultFile2');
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
      const { init, face } = partsOf(text);
      const [body, emit] = face.vars.map((v) => v.expr);

      expect(body).toStrictEqual(topLevel);
      expect(body.span).not.toBeNull();

      // The desugaring's own functions are not a part of the program's text.
      for (const fn of [init, emit]) {
        expect(fn).toBeInstanceOf(FunctionNode);
        expect(fn.span).toBeNull();
      }
    });
  });
});

describe('VatMains.vatProgramOf()', () => {
  test('gives the call of `main`, for a program which declares it', () => {
    const { call, init } = VatMains.vatProgramOf(
      FlanParser.parseProgram('fn main() => 1'));

    expect(call).not.toBeNull();
    expect(/** @type {Block} */ (init.expr).result).toBe(call);
  });

  test('gives the call of a top-level program\'s body', () => {
    const { call, topLevel } = VatMains.vatProgramOf(
      FlanParser.parseTopLevelProgram('1'));
    const target = /** @type {VarRef} */ (/** @type {Call} */ (call).target);

    expect(call).toBeInstanceOf(Call);
    expect(target.name).toBe('vatBody');
    expect(topLevel?.face.instanceMethods[0].expr).toBe(call);
  });

  test('gives the program\'s span to an init function which runs its code', () => {
    for (const text of ['=> 1', 'fn main() => 1']) {
      const program = FlanParser.parseProgram(text, 'p');

      expect(program.span).not.toBeNull();
      expect(VatMains.vatProgramOf(program).init.span).toEqual(program.span);
    }
  });

  test('gives no call for any other program', () => {
    expect(VatMains.vatProgramOf(FlanParser.parseProgram('=> 1')).call)
      .toBeNull();
  });
});

describe('FlanParser.parseImports()', () => {
  test('parses import statements alone', () => {
    const imports = FlanParser.parseImports(
      'import { json } from core:dataFormats\nimport base from core:base');

    expect(imports.map((i) => i.source))
      .toStrictEqual(['core:dataFormats', 'core:base']);
  });

  test('gives each import a span with the text\'s path', () => {
    const source  =
      'import { json } from core:dataFormats; import base from core:base';
    const spansOf = (/** @type {?string} */ path) =>
      FlanParser.parseImports(source, path).map((i) => i.span);

    expect(spansOf('p')).toStrictEqual([
      { path: 'p', start: 0, length: 37 }, { path: 'p', start: 39, length: 26 }
    ]);
    expect(spansOf(null)).toStrictEqual([
      { start: 0, length: 37 }, { start: 39, length: 26 }
    ]);
  });

  test('gives them to a program parsed after them, with their own path', () => {
    const imports = FlanParser.parseImports(
      'import { json } from core:dataFormats; import tty from core:tty', 'p');
    const program = FlanParser.parseProgram(
      'import { fval1 } from core:dataFormats; [fval1, json, tty.modeOf]',
      'q', {}, imports);

    expect(program.imports.map((i) => i.span)).toStrictEqual([
      { path: 'p', start: 0, length: 37 },
      { path: 'p', start: 39, length: 24 },
      { start: 0, length: 38 }
    ]);
    expect(/** @type {*} */ (program.span).path).toBe('q');
  });

  test.each`
    text                                          | at
    ${'1'}                                        | ${'1:1'}
    ${'import base from core:base\n1'}            | ${'2:1'}
    ${'import base from core:base; unused const'} | ${'1:29'}
    ${'import base from core:base; => 1'}         | ${'1:29'}
    ${'/** Doc. */\nfn f() => 1'}                 | ${'2:1'}
  `('throws for anything else, located where it starts: $text', ({ text, at }) => {
    expect(() => FlanParser.parseImports(text, '(prelude)'))
      .toThrow(`(prelude):${at}: A prelude has import statements only.`);
  });
});

describe('VatMains.initErrorElseNull()', () => {
  const ONE = new FabricInt(1n);

  /**
   * Gets the problem of an initialization's arguments, as its name and facts.
   *
   * @param {*} program The program.
   * @param {Array<*>} args The positional arguments.
   * @param {Array<string>} keys The keywords of the keyword arguments.
   * @returns {?[string, *]} The problem, or `null` if the arguments fit.
   */
  const problemOf = (program, args, keys) => {
    const problem = VatMains.initErrorElseNull(program, args,
      new Map(keys.map((k) => [k, ONE])))?.problem;

    return problem ? [problem.name, problem.facts] : null;
  };

  test('is `null` for any arguments of a program with `main`', () => {
    const program = FlanParser.parseProgram('fn main() => 1');

    expect(problemOf(program, [ONE], ['k'])).toBeNull();
    expect(VatMains.initErrorElseNull(program, [], null)).toBeNull();
  });

  test('is `null` for no arguments, and an error for any, for a program without', () => {
    const program = FlanParser.parseProgram('=> a');
    const facts   = { callee: 'method', name: 'init' };

    expect(VatMains.initErrorElseNull(program, [], null)).toBeNull();
    expect(problemOf(program, [ONE], ['k'])).toEqual(
      ['ArgCount', { ...facts, min: 0, max: 0, actual: 1 }]);
    expect(problemOf(program, [], ['k', 'format'])).toEqual(
      ['KeywordUnknown', { ...facts, keys: ['format', 'k'] }]);
  });

  test.each([
    [0, ['resultFile', 'format'], null, null],
    [0, ['format', 'print', 'resultFile'], null, null],
    [0, [], 'KeywordMissing', { key: 'resultFile' }],
    [0, ['resultFile'], 'KeywordMissing', { key: 'format' }],
    [0, ['a', 'resultFile'], 'KeywordUnknown', { keys: ['a'] }],
    [1, ['a'], 'ArgCount', { min: 0, max: 0, actual: 1 }]
  ])('for a top-level program, with %i positional and the keyword arguments %j, reports %s',
    (count, keys, name, facts) => {
      const problem = problemOf(FlanParser.parseTopLevelProgram('format'),
        Array(count).fill(ONE), keys);

      expect(problem).toEqual((name === null)
        ? null
        : [name, { callee: 'method', name: 'init', ...facts }]);
    });
});
