import { FabricArray, FabricFunction, FabricInt } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Arg, Block, FlanAst, FreeVariables, Function, Literal, VarRef
} from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Environment } from '#p/Environment';

/**
 * Makes `Arg`s of plain records of their fields.
 *
 * @param {*} records The records, each `{ id, kind, key? }`.
 * @returns {Array<Arg>} The argument declarations.
 */
const argsOf = (records) => records.map(
  (/** @type {*} */ r) => Arg.of(r.id, r.kind,
    (r.key === undefined) ? {} : { key: r.key }));

/**
 * Gets plain records of the fields of `Arg`s, for comparing.
 *
 * @param {ReadonlyArray<Arg>} argDecls The argument declarations.
 * @returns {Array<*>} The records, each `{ id, kind, key? }`.
 */
const shapeOf = (argDecls) => argDecls.map((a) => ({
  id: a.id, kind: a.argKind, ...((a.key === null) ? {} : { key: a.key })
}));

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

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

  for (const name of ['exit', 'fileSystem', 'iota', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Evaluates an expression in a new vat's standard global environment, giving
 * the result, or `null` for `void`.
 *
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (text) => {
  const vat = new Vat(ImportSources.CORE);

  return coreVat.prepareExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(envOf(vat));
};

/**
 * Evaluates a block's text in a new vat's standard global environment, giving
 * the JS value of the result, or `null` for `void`.
 *
 * @param {string} text The block's statements.
 * @returns {*} The result.
 */
const run = (text) => {
  const result = evaluate(`{ ${text} }`);

  return (result === null) ? null : result.value;
};

/**
 * Gets the message of the error thrown by a function, and checks its class.
 *
 * @param {function(): *} fn The function.
 * @param {*} errorClass The class the error must be.
 * @returns {string} The message.
 */
const messageOf = (fn, errorClass) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Did not throw.');
};

describe('Function', () => {
  describe('constructor', () => {
    test('makes a node with an id, argument declarations, and an expression', () => {
      const expr     = VarRef.of('x');
      const argDecls = [Arg.of('x', 'required')];
      const node     = Function.of('f', argDecls, expr);

      expect(node.kind).toBe('function');
      expect(node.id).toBe('f');
      expect(node.args).toEqual(argDecls);
      expect(node.expr).toBe(expr);
      expect(node.span).toBeNull();
    });

    test('is the pickle `core.flan.ast.Function@1`', () => {
      const node = Function.of(null, [Arg.of('r', 'rest')],
        Literal.of(new FabricInt(1n)));
      const payload = /** @type {*} */ (node.payload);

      expect(node.tag.string).toBe('core.flan.ast.Function@1');
      expect([...payload.keys()]).toEqual(['args', 'expr']);
      expect(FlanAst.isExpression(node)).toBe(true);
    });

    test('has an `id` field only for a function bound to one', () => {
      const node    = Function.of('g', [], Literal.of(new FabricInt(1n)));
      const payload = /** @type {*} */ (node.payload);

      expect([...payload.keys()]).toEqual(['args', 'expr', 'id']);
    });

    test('has a `name` and no `id` for a method, which binds neither', () => {
      const node    = Function.methodOf('m', [], Literal.of(new FabricInt(1n)));
      const payload = /** @type {*} */ (node.payload);

      expect([...payload.keys()]).toEqual(['args', 'expr', 'name']);
      expect([node.id, node.name, node.ownId, node.shownName])
        .toEqual([null, 'm', null, 'm']);
      expect(FlanAst.withoutSpans(node)).toStrictEqual(node);
    });

    test('throws for both an id and a name', () => {
      expect(() => new Function('f', [], Literal.of(new FabricInt(1n)), null,
        null, false, false, null, null, 'm')).toThrow(FlanArgError);
    });

    test.each([
      ['not an array', 'x'],
      ['a duplicate id', [
        { id: 'a', kind: 'required' }, { id: 'a', kind: 'required' }]],
      ['a rest argument not last', [
        { id: 'a', kind: 'rest' }, { id: 'b', kind: 'required' }]],
      ['a required argument after an optional one', [
        { id: 'a', kind: 'opt' }, { id: 'b', kind: 'required' }]],
      ['an optional argument after a rest one', [
        { id: 'a', kind: 'rest' }, { id: 'b', kind: 'opt' }]],
      ['an unknown kind', [{ id: 'a', kind: 'maybe' }]]
    ])('throws for argument declarations that are %s', (label_unused, argDecls) => {
      expect(() => Function.of(null,
        Array.isArray(argDecls)
          ? argsOf(argDecls)
          : /** @type {*} */ (argDecls),
        Literal.of(new FabricInt(1n)))).toThrow(FlanArgError);
    });

    test('takes required, then optional, then rest arguments', () => {
      const argDecls = /** @type {*} */ ([
        { id: 'a', kind: 'required' }, { id: 'b', kind: 'opt' },
        { id: 'c', kind: 'opt' }, { id: 'd', kind: 'rest' }]);
      const node     = Function.of(null, argsOf(argDecls), VarRef.of('a'));
      const array    = /** @type {*} */ (node.payload).getElseNull('args');
      const kinds    = [0, 1, 2, 3].map((i) =>
        array.getElseNull(i).payload.getElseNull('kind').string);

      expect(shapeOf(node.args)).toEqual(argDecls);
      expect(kinds).toEqual(['required', 'opt', 'opt', 'rest']);
    });

    test('survives `withoutSpans()`', () => {
      const node = Function.of('f', [], VarRef.of('x'), { start: 0, length: 3 });
      const bare = FlanAst.withoutSpans(node);

      expect(bare).toBeInstanceOf(Function);
      expect(bare.span).toBeNull();
      expect(bare.id).toBe('f');
    });
  });

  describe('free variables', () => {
    test('exclude its declared arguments and its own name', () => {
      const node = FlanParser.parseExpression('fn f(a, ...b) => [a, b, f, c]');

      expect([...FreeVariables.of(node)]).toEqual(['c']);
    });

    test('exclude its optional arguments', () => {
      const node = FlanParser.parseExpression('fn (?a, ?b) => [a?, b ?? c]');

      expect([...FreeVariables.of(node)]).toEqual(['c']);
    });
  });

  describe('parsing', () => {
    test('gives a `Function` with the argument declarations in order', () => {
      const node = /** @type {*} */ (
        FlanParser.parseExpression('fn (a, b, ...c) { return [a, b, c] }'));

      expect(node.kind).toBe('function');
      expect(node.id).toBeNull();
      expect(shapeOf(node.args)).toEqual([
        { id: 'a', kind: 'required' }, { id: 'b', kind: 'required' },
        { id: 'c', kind: 'rest' }
      ]);
      expect(node.expr.kind).toBe('block');
    });

    test('marks optional arguments, with or without a space after `?`', () => {
      const node = /** @type {*} */ (
        FlanParser.parseExpression('fn (a, ?b, ? c, ...d) => [a, ?b, ?c, d]'));

      expect(shapeOf(node.args)).toEqual([
        { id: 'a', kind: 'required' }, { id: 'b', kind: 'opt' },
        { id: 'c', kind: 'opt' }, { id: 'd', kind: 'rest' }
      ]);
    });

    test.each([
      ['fn (x, x) => x', 'Cannot declare `x` twice.'],
      ['fn (if) => 1', 'Cannot declare `if`: it is a reserved word.'],
      ['fn (...a, b) => 1',
        'Unexpected token `b`; expected a keyword argument or `)`.'],
      ['fn (?a, b) => 1',
        'Cannot put the required argument `b` after an optional one.'],
      ['fn (?a, a) => 1', 'Cannot declare `a` twice.'],
      ['fn (...?a) => 1', 'Unexpected token `?`; expected an identifier.'],
      ['fn (??a) => 1', 'Unexpected token `??`; expected an identifier.'],
      ['fn (?a b) => 1', 'Unexpected token `b`; expected `,` or `)`.'],
      ['fn (a?) => 1', 'Unexpected token `?`; expected `,` or `)`.'],
      ['fn () {}.x', 'Cannot use a `fn` as an operand without parentheses.'],
      ['fn () { break }', 'Cannot use `break` outside a loop.'],
      ['fn () { continue }', 'Cannot use `continue` outside a loop.']
    ])('throws for `%s`', (text, message) => {
      expect(messageOf(() => FlanParser.parseExpression(text),
        FlanSyntaxError)).toContain(message);
    });
  });

  describe('a result which must produce a value', () => {
    test('is parsed as such from an unmarked `=>`, and not from `=> ?`', () => {
      expect(/** @type {*} */ (FlanParser.parseExpression('fn () => 1'))
        .resultOpt).toBe(false);
      expect(/** @type {*} */ (FlanParser.parseExpression('fn () => ?1'))
        .resultOpt).toBe(true);
      expect(/** @type {*} */ (FlanParser.parseExpression('fn () { 1 }'))
        .resultOpt).toBe(true);
    });

    test('is a runtime error where a call produces `void`', () => {
      expect(messageOf(() => run('const f = fn () => {}[@a]; => f()'),
        FlanRuntimeError)).toMatch(
        /Cannot use an expression which produces `void` as the result of this function\./);
      expect(messageOf(
        () => run('const f = fn (b) => b ? (return 1) : void; => f(false)'),
        FlanRuntimeError)).toMatch(/as the result of this function/);
    });

    test('is not an error where a `return` with no value leaves it', () => {
      expect(run('const f = fn (b) => b ? 1 : (return); => f(false) ?? 2'))
        .toBe(2n);
      expect(run('const f = fn () { => { => [(return)] } }; => f() ?? 2'))
        .toBe(2n);
    });

    test('is not an error where marked, or for a block\'s function', () => {
      expect(run('const f = fn () => ?void; => f() ?? 1')).toBe(1n);
      expect(run('const f = fn () { void }; => f() ?? 2')).toBe(2n);
    });
  });

  describe('evaluation', () => {
    test('makes a function', () => {
      const fn = evaluate('fn f(a) => a');

      expect(fn).toBeInstanceOf(FabricFunction);
      expect(fn.name).toBe('f');
      expect(fn.arity).toBe(1);
      expect(fn.hasRest).toBe(false);
    });

    test('makes a new function each time', () => {
      const result = evaluate('[fn () => 1, fn () => 1]');

      expect(result.getElseNull(0)).not.toBe(result.getElseNull(1));
    });

    test('binds declared arguments, and a rest argument to an array', () => {
      const result = evaluate('(fn (a, ...r) => [a, r])(1, 2, 3)');

      const rest = result.getElseNull(1);

      expect(result).toBeInstanceOf(FabricArray);
      expect(result.length).toBe(2);
      expect(result.getElseNull(0).value).toBe(1n);
      expect(rest.length).toBe(2);
      expect([rest.getElseNull(0).value, rest.getElseNull(1).value])
        .toEqual([2n, 3n]);
    });

    test('has the range of counts its optional arguments give', () => {
      const fn = evaluate('fn (a, ?b, ?c) => [a, ?b, ?c]');

      expect(fn.arity).toBe(1);
      expect(fn.optCount).toBe(2);
      expect(fn.hasRest).toBe(false);
    });

    test('binds a passed optional argument to its value', () => {
      expect(run('const f = fn (a, ?b) => [a, b]; => f(1, 2)[1]')).toBe(2n);
    });

    test('binds an omitted optional argument to `void`', () => {
      expect(evaluate('(fn (?a) => ?a)()')).toBeNull();
      expect(run('const f = fn (?a) => a ?? 5; => f()')).toBe(5n);
      expect(run('const f = fn (?a) => a?; => f()')).toBe(false);
      expect(run('const f = fn (?a) => a?; => f(1)')).toBe(true);
    });

    test('gives a rest argument the values passed after the optional ones', () => {
      expect(run('const f = fn (?-, ...r) => r.length; => f(1, 2, 3)'))
        .toBe(2n);
      expect(run('const f = fn (?-, ...r) => r.length; => f()'))
        .toBe(0n);
    });

    test('lets a closure see an omitted optional argument', () => {
      expect(run('const f = fn (?a) => fn () => a?; => f()()')).toBe(false);
    });

    test('errs at the reference when an omitted one is used for a value', () => {
      const text = '(fn (?a) => a + 1)()';

      try {
        evaluate(text);
      } catch (e) {
        expect(e).toBeInstanceOf(FlanRuntimeError);
        expect(/** @type {*} */ (e).message).toBe('@12+1: Cannot use an '
          + 'expression which produces `void` as a method argument.');
        expect(/** @type {*} */ (e).span).toEqual({ start: 12, length: 1 });
        return;
      }

      throw new Error('Did not throw.');
    });

    test('closes over the environment it is made in', () => {
      expect(run('const k = 7; const f = fn () => k; => f()')).toBe(7n);
    });

    test('can call itself by its name', () => {
      expect(run('const f = fn fact(n) => n <= 1 ? 1 : n * fact(n - 1); '
        + '=> f(10)')).toBe(3628800n);
    });

    test('produces `void` from a block without `=>`', () => {
      expect(evaluate('(fn () { 1 })()')).toBeNull();
    });

    test.each([
      ['block k { const f = fn () { break k @out }; f(); => @never }',
        'out'],
      ['block out { while (true) { (fn () { break out @done })() } }',
        'done'],
      ['{ const each = fn (f) => f(); '
        + '=> block out { while (true) { each(fn () { break out @passed }) } } }',
      'passed']
    ])('escapes out of the function: `%s`', (text, name) => {
      expect(evaluate(text).string).toBe(name);
    });

    test('ends a named `break` which has finished with an error', () => {
      const text =
        '{ const late = block k { => fn () { break k 1 } }; => late() }';

      expect(messageOf(() => evaluate(text), FlanRuntimeError))
        .toContain('Cannot `break`: its block has finished.');
    });

    // `late` gives its own `return` breaker as its result with `=>`, so that
    // the call after it has finished is the breaker's only use.
    const lateReturn = '{ const late = fn () { if (false) { return }; '
      + '=> #ident("break return") }; => late().break(1) }';
    // An unnamed `break` or `continue` cannot reach a loop out of a
    // function (a syntax error), so these give the loop's breakers, by
    // name, out of the loop.
    const lateBreak = '{ const late = while (true) { '
      + 'break #ident("break break") }; => late.break() }';
    const lateContinue = '{ const late = while (true) { '
      + 'break #ident("break continue") }; => late.break() }';

    test.each([
      [lateReturn, 'Cannot return: its function call has finished.'],
      [lateBreak, 'Cannot `break`: its loop has finished.'],
      [lateContinue, 'Cannot `continue`: its loop has finished.']
    ])('words a finished escape by its keyword: `%s`', (text, message) => {
      expect(messageOf(() => evaluate(text), FlanRuntimeError))
        .toContain(message);
    });

    test.each([
      ['(fn f(x) => x)(1, 2)', 'Function `f` takes 1 argument; got 2.'],
      ['(fn (x, -) => x)(1)', 'Function takes 2 arguments; got 1.'],
      ['(fn g(-, ...r) => r)()', 'Function `g` takes at least 1 argument; got 0.'],
      ['(fn f(a, ?-) => a)()', 'Function `f` takes 1 or 2 arguments; got 0.'],
      ['(fn f(a, ?-) => a)(1, 2, 3)',
        'Function `f` takes 1 or 2 arguments; got 3.'],
      ['(fn (?-, ?-, ?-) => 1)(1, 2, 3, 4)',
        'Function takes 0 through 3 arguments; got 4.'],
      ['(fn g(-, ?-, ...r) => r)()',
        'Function `g` takes at least 1 argument; got 0.']
    ])('throws for the wrong count: `%s`', (text, message) => {
      expect(messageOf(() => evaluate(text), FlanRuntimeError))
        .toContain(message);
    });

    describe('`return`', () => {
      test.each([
        ['{ const sign = fn (n) { if (n < 0) { return @neg }; return @pos }; '
          + '=> sign(-1) }', 'neg'],
        ['{ const sign = fn (n) { if (n < 0) { return @neg }; return @pos }; '
          + '=> sign(1) }', 'pos'],
        ['(fn () { while (true) { return @loop } })()', 'loop'],
        ['(fn () { unused const x = [(return @early)]; return @late })()',
          'early'],
        ['(fn () { const inner = fn () { return @in }; inner(); '
          + 'return @out })()', 'out'],
        ['(fn (x) { return x ? @yes : @no })(true)', 'yes']
      ])('ends the call: `%s`', (text, name) => {
        expect(evaluate(text).string).toBe(name);
      });

      test('alone or with `void`, gives `void`', () => {
        expect(evaluate('(fn () { return })()')).toBeNull();
        expect(evaluate('(fn () { return ?void })()')).toBeNull();
        expect(evaluate('(fn () { return void ?? 5 })()').value).toBe(5n);
        expect(() => evaluate('(fn () { return {}[@a] })()')).toThrow(
          'Cannot use an expression which produces `void` as the value of a '
            + '`break` or `return`.');
      });

      test('wraps the body only when it uses `return`', () => {
        const breakerOf = (/** @type {string} */ text) => {
          const fn = FlanParser.parseExpression(text);

          expect(fn).toBeInstanceOf(Function);
          return /** @type {Block} */ (
            /** @type {import('@this/flan-ast').Function} */ (fn).expr
          ).breakerName;
        };

        expect(breakerOf('fn () { 1 }')).toBeNull();
        expect(breakerOf('fn () { return 1 }')).toBe('break return');
        expect(breakerOf('fn () { fn () { return 1 } }')).toBeNull();
      });

      test('takes a sequence number per call only for a breaker it makes', () => {
        // `g`'s `return` needs no breaker; `h`'s breaker is taken as a value,
        // so each call makes one.
        expect(run('const f = fn () => 1; const g = fn () { return 1 }; '
          + 'const h = fn () { unused const b = #ident("break return"); return 1 }; '
          + 'const a = intrinsics.iota().sequence; f(); f(); const b = intrinsics.iota().sequence; '
          + 'g(); g(); const c = intrinsics.iota().sequence; '
          + 'h(); h(); const d = intrinsics.iota().sequence; '
          + '=> (b - a) * 100 + (c - b) * 10 + (d - c)')).toBe(113n);
      });

      test.each([
        ['return 1', 'Cannot use `return` outside a function.'],
        ['fn () { return => 1 }',
          'Cannot use a `=>` after `return`: write `return <value>`.'],
        ['fn () { return.class }',
          'Cannot use a `return` as an operand without parentheses.']
      ])('throws for `%s`', (text, message) => {
        expect(messageOf(() => FlanParser.parseExpression(`{ ${text} }`),
          FlanSyntaxError)).toContain(message);
      });
    });
  });

  describe('`?` arguments', () => {
    test.each`
      text                                                          | expected
      ${'fn f(a, ?b) => [a, b ?? 0]; fn g(a, ?b) => f(a, ?b); => g(1)'}   | ${[1n, 0n]}
      ${'fn f(a, ?b) => [a, b ?? 0]; fn g(a, ?b) => f(a, ?b); => g(1, 2)'} | ${[1n, 2n]}
      ${'fn f(...r) => r; => f(?void, 1, ?2, ?(void ?? 3))'}              | ${[1n, 2n, 3n]}
      ${'fn f(...r) => r; => f(?void)'}                                   | ${[]}
      ${'fn f(...r) => r; const r = { a: 1 }; => f(?r[@b], ?r[@a])'}      | ${[1n]}
      ${'fn f(...r) => r; => f(? 1 , 2)'}                                 | ${[1n, 2n]}
      ${'const s = "abc"; => [s.locate(?#char("c"))]'}                           | ${[2n]}
    `('`$text` is $expected', ({ text, expected }) => {
      const result = /** @type {FabricArray} */ (evaluate(`{ ${text} }`));
      const values = Array.from({ length: result.length },
        (_unused, i) => /** @type {*} */ (result.getElseNull(i)).value);

      expect(values).toEqual(expected);
    });

    test('evaluates the operand once', () => {
      let count = 0;
      const vat = new Vat(StandardImports.of({
        stdout: {
          printStr:   () => { count++; return null; },
          printValue: () => null
        },
        stderr: { printStr: () => null, printValue: () => null }
      }));

      coreVat.prepareExpression(FlanParser.parseExpression(
        '{ fn f(...r) => r; => f(?stdout.printStr("x"), 1) }'))
        .evaluateElseNull(envOf(vat));
      expect(count).toBe(1);
    });

    test.each([
      ['f(?a + 1)',
        'Cannot use `+` in an operand marked with `?` without parentheses.'],
      ['f(?a ?? b)',
        'Cannot use `??` in an operand marked with `?` without parentheses.'],
      ['f(?a ? 1 : 2)',
        'Cannot use `?` in an operand marked with `?` without parentheses.'],
      ['f(?)', 'Unexpected token `)`; expected an expression.'],
      ['f(?...a)', 'Unexpected token `...`; expected an expression.'],
      ['f(?a b)', 'Unexpected token `b`; expected `,` or `)`.']
    ])('throws for `%s`', (text, message) => {
      expect(messageOf(() => FlanParser.parseExpression(text),
        FlanSyntaxError)).toContain(message);
    });
  });
});
