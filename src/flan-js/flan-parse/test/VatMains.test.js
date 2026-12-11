import { FlanAstError } from '@this/error';
import {
  Block, Function as FunctionNode, VarRef, VarSet
} from '@this/flan-ast';
import { FlanParser, VatMains } from '@this/flan-parse';

describe('VatMains.programOf()', () => {
  test('a program without `main` gives an init function giving a function of its body', () => {
    const program = FlanParser.parseProgram('=> 1');
    const init    = /** @type {*} */ (VatMains.programOf(program).body);

    expect(init).toBeInstanceOf(FunctionNode);
    expect(init.params).toStrictEqual([]);
    expect(init.expr).toBeInstanceOf(FunctionNode);
    expect(init.expr.params).toStrictEqual([]);
    expect(init.expr.expr).toBe(program.body);
    expect(init.systemMade).toBe(false);
    expect(init.expr.systemMade).toBe(false);
  });

  test('a program with `main` gives an init function of no arguments ending with `main`', () => {
    const init = /** @type {*} */ (VatMains.programOf(
      FlanParser.parseProgram('const x = 1\nfn main(y) => x + y')).body);

    expect(init).toBeInstanceOf(FunctionNode);
    expect(init.params).toStrictEqual([]);
    expect(init.expr).toBeInstanceOf(Block);
    expect(init.expr.result).toBeInstanceOf(VarRef);
    expect(init.expr.result.name).toBe('main');
  });

  test('a program with `main` and `init` gives an init function calling `init`', () => {
    const init = /** @type {*} */ (VatMains.programOf(FlanParser.parseProgram(
      'let n = 0\nfn init(k) { n = k }\nfn main() => n')).body);

    expect(init.params.map((p) => [p.kind, p.name])).toStrictEqual(
      [['rest', 'vat args'], ['keywordRest', 'vat keywords']]);

    // The innermost block's result: a block calling `init`, giving `main`.
    let block = init.expr;

    while (block.result.kind === 'block' && block.result.result.kind === 'block') {
      block = block.result;
    }

    const ending = block.result;

    expect(ending.statements[0].target.name).toBe('init');
    expect(ending.result.name).toBe('main');
  });

  test('the names it adds avoid the program\'s', () => {
    const init = /** @type {*} */ (VatMains.programOf(FlanParser.parseProgram(
      'const #ident("vat args") = 1\nfn init() {}\nfn main() => #ident("vat args")'))
      .body);

    expect(init.params.map((p) => p.name))
      .toStrictEqual(['vat args 2', 'vat keywords']);
  });

  test('a program with `main` and a result of its own is an error', () => {
    expect(() => VatMains.programOf(
      FlanParser.parseProgram('fn main() => 1\n=> 2')))
      .toThrow(FlanAstError);
  });

  describe('a top-level program', () => {
    test('gives an init function of no arguments giving a run function', () => {
      const init = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('it; it + 1', null, 'it')).body);

      expect(init).toBeInstanceOf(FunctionNode);
      expect(init.params).toStrictEqual([]);
      expect(init.expr).toBeInstanceOf(Block);
      expect(init.expr.result).toBeInstanceOf(FunctionNode);
      expect(init.expr.result.params.map((p) => [p.kind, p.name]))
        .toStrictEqual([['rest', 'vatArgs']]);
    });

    test('binds the run\'s value under the program\'s own name for it', () => {
      const init  = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('value', null, 'value')).body);
      const start = init.expr.vars[0].expr;

      expect(start).toBeInstanceOf(FunctionNode);
      expect(start.params.map((p) => p.name)).toStrictEqual(['value']);
    });

    test('runs each statement in a step of its own', () => {
      const init  = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('1; 2; 3')).body);
      const start = init.expr.vars[0].expr;

      // The run's start stores its first step, a function whose block runs
      // the first statement, then stores the step for the rest.
      const firstSet = start.expr.statements[0];

      expect(firstSet).toBeInstanceOf(VarSet);
      expect(firstSet.name).toBe('vatNextStep');

      const first = firstSet.expr.expr;

      expect(first.statements.length).toBe(2);
      expect(first.statements[1]).toBeInstanceOf(VarSet);
      expect(first.statements[1].name).toBe('vatNextStep');

      const second = first.statements[1].expr.expr;
      const third  = second.statements[1].expr.expr;

      expect(second.statements.length).toBe(2);
      expect(third.statements.length).toBe(1);
    });

    test('its names avoid the program\'s', () => {
      const init = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('vatArgs', null, 'vatArgs')).body);

      expect(init.expr.result.params[0].name).toBe('vatArgs2');
    });

    test('marks its own functions system-made, and the program\'s not', () => {
      const init  = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('fn f() => 1; f()')).body);
      const start = init.expr.vars[0].expr;
      const emit  = start.expr.vars
        .find((/** @type {*} */ v) => (v.name === FunctionNode.EMIT_NAME))
        .expr;
      const first = start.expr.statements[0].expr;
      const f     = first.expr.funcs[0];

      for (const fn of [init, init.expr.result, start, first]) {
        expect(fn.systemMade).toBe(true);
        expect(fn.systemIotaName).toBeNull();
      }

      expect(emit.systemMade).toBe(true);
      expect(emit.systemIotaName).toBe('emit');
      expect(f.name).toBe('f');
      expect(f.systemMade).toBe(false);
      expect(f.systemIotaName).toBeNull();
    });
  });
});

describe('FlanParser.parseImports()', () => {
  test('parses import statements alone', () => {
    const imports = FlanParser.parseImports(
      'import { stdout } from cap:\nimport dataFormats from core:dataFormats');

    expect(imports.map((i) => i.source))
      .toStrictEqual(['cap:', 'core:dataFormats']);
  });

  test('refuses anything else', () => {
    expect(() => FlanParser.parseImports('import { stdout } from cap:\n1'))
      .toThrow();
  });
});
