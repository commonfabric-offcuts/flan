import { FlanAstError } from '@this/error';
import {
  Block, Call, Function as FunctionNode, VarSet
} from '@this/flan-ast';
import { FlanParser, VatMains } from '@this/flan-parse';

/**
 * Gets the function an init function which binds a program's free names
 * calls: the one whose keyword parameters they are.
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
    expect(init.params.map((p) => [p.kind, p.name]))
      .toStrictEqual([['opt', 'vat grant']]);
    expect(init.expr).toBeInstanceOf(Call);
    expect(init.expr.staticMessage).toBeNull();
    expect(init.expr.name).toBe('op ()');
    expect(bound).toBeInstanceOf(FunctionNode);
    expect(bound.params.map((p) => [p.kind, p.name, p.key])).toStrictEqual([
      ['keyword', 'a', 'a'], ['keyword', 'b', 'b'],
      ['keywordRest', 'vat rest', undefined]
    ]);
    expect(bound.expr).toBe(program.body);
    expect(init.systemMade).toBe(true);
    expect(bound.systemMade).toBe(true);
  });

  test('a program with `main` gives an init function of any arguments, calling `main` with them', () => {
    const init = /** @type {*} */ (VatMains.programOf(
      FlanParser.parseProgram('const x = 1\nfn main(y) => x + y')).body);

    expect(init).toBeInstanceOf(FunctionNode);
    expect(init.params.map((p) => [p.kind, p.name])).toStrictEqual(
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

    expect(init.params.map((p) => p.name))
      .toStrictEqual(['vat args 2', 'vat keywords']);
  });

  test('a program with `main` and a result of its own is an error', () => {
    expect(() => VatMains.programOf(
      FlanParser.parseProgram('fn main() => 1\n=> 2')))
      .toThrow(FlanAstError);
  });

  describe('a top-level program', () => {
    test('gives an init function of the grant giving a run function', () => {
      const init  = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('it; it + x', null, 'it')).body);
      const bound = boundOf(init);

      expect(init).toBeInstanceOf(FunctionNode);
      expect(init.params.map((p) => [p.kind, p.name]))
        .toStrictEqual([['opt', 'vat grant']]);
      expect(bound.params.map((p) => [p.kind, p.name])).toStrictEqual(
        [['keyword', 'x'], ['keywordRest', 'vat rest']]);
      expect(bound.expr).toBeInstanceOf(Block);
      expect(bound.expr.result).toBeInstanceOf(FunctionNode);
      expect(bound.expr.result.params.map((p) => [p.kind, p.name]))
        .toStrictEqual([['rest', 'vatArgs']]);
    });

    test('binds the run\'s value under the program\'s own name for it', () => {
      const init  = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('value', null, 'value')).body);
      const start = boundOf(init).expr.vars[0].expr;

      expect(start).toBeInstanceOf(FunctionNode);
      expect(start.params.map((p) => p.name)).toStrictEqual(['value']);
    });

    test('runs each statement in a step of its own', () => {
      const init  = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('1; 2; 3')).body);
      const start = boundOf(init).expr.vars[0].expr;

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

      expect(boundOf(init).expr.result.params[0].name).toBe('vatArgs2');
    });

    test('marks its own functions system-made, and the program\'s not', () => {
      const init  = /** @type {*} */ (VatMains.programOf(
        FlanParser.parseTopLevelProgram('fn f() => 1; f()')).body);
      const bound = boundOf(init);
      const start = bound.expr.vars[0].expr;
      const emit  = start.expr.vars
        .find((/** @type {*} */ v) => (v.name === FunctionNode.EMIT_NAME))
        .expr;
      const first = start.expr.statements[0].expr;
      const f     = first.expr.funcs[0];

      for (const fn of [init, bound, bound.expr.result, start, first]) {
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
      'import { json } from core:dataFormats\nimport base from core:base');

    expect(imports.map((i) => i.source))
      .toStrictEqual(['core:dataFormats', 'core:base']);
  });

  test('refuses anything else', () => {
    expect(() => FlanParser.parseImports('import base from core:base\n1'))
      .toThrow();
  });
});
