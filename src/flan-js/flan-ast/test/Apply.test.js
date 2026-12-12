import { FabricArray, FabricInt } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { FlanAst, FreeVariables } from '@this/flan-ast';
import { FlanRuntime, ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Apply } from '#x/Apply';
import { Call } from '#x/Call';
import { Intrinsics } from '#x/Intrinsics';
import { Literal } from '#x/Literal';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';

/** @typedef {import('@this/flan-exec').Environment} Environment */

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would import
 * them (from `cap:` and `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

describe('Apply', () => {
  test('holds its target, its method name, and its arguments\' expression', () => {
    const target = VarRef.of('f');
    const args   = VarRef.of('xs');
    const apply  = Apply.of(target, Call.CALL_METHOD, args);

    expect(apply.kind).toBe('apply');
    expect(apply.target).toBe(target);
    expect(apply.name).toBe('op ()');
    expect(apply.args).toBe(args);
    expect(apply.span).toBe(null);
    expect(Object.isFrozen(apply)).toBe(true);
    expect(apply.tag.string).toBe('core.flan.ast.Apply@1');
    expect(apply.equals(
      Apply.of(VarRef.of('f'), 'op ()', VarRef.of('xs')))).toBe(true);
    expect(apply.equals(
      Call.of(VarRef.of('f'), 'op ()', [VarRef.of('xs')]))).toBe(false);
  });

  test('lists the free variables of its target and arguments', () => {
    const apply = Apply.of(VarRef.of('f'), 'm',
      FlanParser.parseExpression('[a, ...b, f]'));

    expect(FreeVariables.of(apply)).toStrictEqual(['f', 'a', 'b']);
  });

  test('holds a span, which `FlanAst.withoutSpans()` takes out', () => {
    const apply = Apply.of(VarRef.of('f'), 'm', VarRef.of('xs'),
      { path: 'p', start: 0, length: 9 });

    expect(apply.span).toStrictEqual({ path: 'p', start: 0, length: 9 });
    expect(FlanAst.withoutSpans(apply).span).toBe(null);
    expect(FlanAst.withoutSpans(apply).equals(
      Apply.of(VarRef.of('f'), 'm', VarRef.of('xs')))).toBe(true);
  });

  test('throws an argument error for a bad target, name, or arguments', () => {
    // @ts-expect-error: a `VarDef` for a target, on purpose
    expect(() => Apply.of(VarDef.of('v', VarRef.of('a')), 'f', VarRef.of('xs')))
      .toThrow(FlanArgError);
    // @ts-expect-error: a number for a name, on purpose
    expect(() => Apply.of(VarRef.of('f'), 1, VarRef.of('xs')))
      .toThrow(FlanArgError);
    // @ts-expect-error: an array of nodes for the arguments, on purpose
    expect(() => Apply.of(VarRef.of('f'), 'm', [VarRef.of('xs')]))
      .toThrow(FlanArgError);
    expect(() => Apply.of(VarRef.of('f'), 'm',
      // @ts-expect-error: a `VarDef` for the arguments, on purpose
      VarDef.of('s', VarRef.of('xs'))))
      .toThrow(FlanArgError);
  });

  describe('is what a call with a spread among its arguments parses to', () => {
    const parse = (text) =>
      FlanAst.withoutSpans(FlanParser.parseExpression(text));

    test('with just a spread, its conversion is the arguments', () => {
      // `intrinsics."infix as"(xs, intrinsics.Array)`: the spread's own
      // conversion.
      const asArray = Call.of(Intrinsics.of(), Intrinsics.AS_METHOD,
        [VarRef.of('xs'), Call.of(Intrinsics.of(), 'get Array', [])]);

      expect(parse('f(...xs)').equals(
        Apply.of(VarRef.of('f'), 'op ()', asArray))).toBe(true);
      expect(parse('t.m(...xs)').equals(
        Apply.of(VarRef.of('t'), 'm', asArray))).toBe(true);
    });

    test('otherwise, the arguments are as an array literal of them', () => {
      expect(parse('t.m(a, ...xs, 2)').equals(
        Apply.of(VarRef.of('t'), 'm', parse('[a, ...xs, 2]')))).toBe(true);
      expect(parse('f(...xs, ...ys)').equals(
        Apply.of(VarRef.of('f'), 'op ()', parse('[...xs, ...ys]'))))
        .toBe(true);
    });

    test('literal arguments around a spread become literal pieces', () => {
      const apply = /** @type {Apply} */ (parse('f(1, 2, ...xs)'));
      const args  = /** @type {Call} */ (apply.args);

      expect(apply.kind).toBe('apply');
      expect(args.kind).toBe('call');
      expect(args.name).toBe('concat');
      expect(args.target.equals(
        Literal.of(new FabricArray([new FabricInt(1n), new FabricInt(2n)]))))
        .toBe(true);
    });

    test('a call without a spread is still a `Call`', () => {
      expect(parse('f(1, xs)').kind).toBe('call');
      expect(parse('t.m()').kind).toBe('call');
    });

    test('its arguments\' span runs from its `(` through its `)`', () => {
      const apply = /** @type {Apply} */ (
        FlanParser.parseExpression('t.m( 1, ...xs )', 'p'));

      expect(apply.span).toStrictEqual({ path: 'p', start: 0, length: 15 });
      expect(apply.args.span).toStrictEqual({ start: 3, length: 12 });
    });
  });

  describe('evaluates', () => {
    const env = envOf(new Vat(ImportSources.CORE));
    const run = (node) =>
      () => FlanRuntime.prepareExpression(node).evaluate(env);
    const value = (text) => run(FlanParser.parseExpression(text))();

    test('with the array\'s elements as the arguments', () => {
      expect(value('[1, 2].concat(...[[3], [4]])')
        .equals(value('[1, 2, 3, 4]'))).toBe(true);
      expect(value('intrinsics.array(0, ...[1, 2], 3)')
        .equals(value('[0, 1, 2, 3]'))).toBe(true);
      expect(value('intrinsics.array(...[])').equals(value('[]'))).toBe(true);
    });

    test('checking the count against the array\'s length', () => {
      expect(run(FlanParser.parseExpression('(fn f() => 1)(...[1, 2])')))
        .toThrow('Function `f` takes 0 arguments; got 2.');
      expect(run(FlanParser.parseExpression('[1].hash(...[])')))
        .toThrow('Method `.hash()` takes 1 argument; got 0.');
    });

    test('requiring an array with no holes, located at the arguments', () => {
      expect(run(FlanParser.parseExpression('(fn f() => 1)(...[hole])', 'p')))
        .toThrow('p@17+6: Arguments must not have holes; index 0 is a hole.');
      expect(run(FlanParser.parseExpression('(fn f() => 1)(1, ...[hole])', 'p')))
        .toThrow('p@13+14: Arguments must not have holes; index 1 is a hole.');
      expect(run(Apply.of(Intrinsics.of(), 'array', Literal.of(new FabricInt(1n)),
        { path: 'p', start: 0, length: 5 })))
        .toThrow('p@0+5: Arguments must be a value of type `array`; got `int`.');
    });

    test('requiring the arguments to produce a value', () => {
      // Built directly: a parsed spread's `void` operand is first an
      // argument of its conversion, `infix as`.
      const name = FlanParser.parseExpression('intrinsics.iota().name');

      expect(run(Apply.of(FlanParser.parseExpression('fn f() => 1'), 'op ()', name)))
        .toThrow('Cannot use an expression which produces `void` as the arguments of a call.');
      expect(run(Apply.of(Literal.of(new FabricArray([])), 'f', name)))
        .toThrow('Cannot use an expression which produces `void` as the arguments of a method call.');
      expect(run(FlanParser.parseExpression('[1].hash(...intrinsics.iota().name)')))
        .toThrow('Cannot use an expression which produces `void` as a method argument.');
    });
  });
});
