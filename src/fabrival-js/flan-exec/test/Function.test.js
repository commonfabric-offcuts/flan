import { FabricArray, FabricFunction, FabricInt } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';
import {
  FlanAst, FreeVariables, Function, Literal, VarRef
} from '@this/flan-ast';
import { FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Evaluates an expression in a new vat's standard global environment, giving
 * the result, or `null` for no value.
 *
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (text) => {
  const vat = new Vat();

  return FlanRuntime.prepareExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(vat.globalEnvironment);
};

/**
 * Evaluates a block's text in a new vat's standard global environment, giving
 * the JS value of the result, or `null` for no value.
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
    test('makes a node with a name, parameters, and an expression', () => {
      const expr   = VarRef.of('x');
      const params =
        [{ name: 'x', kind: /** @type {'required'} */ ('required') }];
      const node   = Function.of('f', params, expr);

      expect(node.kind).toBe('function');
      expect(node.name).toBe('f');
      expect(node.params).toEqual(params);
      expect(node.expr).toBe(expr);
      expect(node.span).toBeNull();
    });

    test('is the instance `core.flan.ast.Function@1`', () => {
      const node = Function.of(null, [{ name: 'r', kind: 'rest' }],
        Literal.of(new FabricInt(1n)));
      const payload = /** @type {*} */ (node.payload);

      expect(node.tag.string).toBe('core.flan.ast.Function@1');
      expect([...payload.keys()]).toEqual(['expr', 'params']);
      expect(FlanAst.isExpression(node)).toBe(true);
    });

    test('has a `name` field only for a named function', () => {
      const node    = Function.of('g', [], Literal.of(new FabricInt(1n)));
      const payload = /** @type {*} */ (node.payload);

      expect([...payload.keys()]).toEqual(['expr', 'name', 'params']);
    });

    test.each([
      ['not an array', 'x'],
      ['a duplicate name', [
        { name: 'a', kind: 'required' }, { name: 'a', kind: 'required' }]],
      ['a rest parameter not last', [
        { name: 'a', kind: 'rest' }, { name: 'b', kind: 'required' }]],
      ['an unknown kind', [{ name: 'a', kind: 'optional' }]]
    ])('rejects parameters that are %s', (label_unused, params) => {
      expect(() => Function.of(null, /** @type {*} */ (params),
        Literal.of(new FabricInt(1n)))).toThrow(FabrivalArgumentError);
    });

    test('survives `withoutSpans()`', () => {
      const node = Function.of('f', [], VarRef.of('x'), { start: 0, length: 3 });
      const bare = FlanAst.withoutSpans(node);

      expect(bare).toBeInstanceOf(Function);
      expect(bare.span).toBeNull();
      expect(bare.name).toBe('f');
    });
  });

  describe('free variables', () => {
    test('exclude its parameters and its own name', () => {
      const node = FlanParser.parseExpression('fn f(a, ...b) => [a, b, f, c]');

      expect([...FreeVariables.of(node)]).toEqual(['c']);
    });
  });

  describe('parsing', () => {
    test('gives a `Function` with the parameters in order', () => {
      const node = /** @type {*} */ (
        FlanParser.parseExpression('fn (a, b, ...c) { => a }'));

      expect(node.kind).toBe('function');
      expect(node.name).toBeNull();
      expect(node.params).toEqual([
        { name: 'a', kind: 'required' }, { name: 'b', kind: 'required' },
        { name: 'c', kind: 'rest' }
      ]);
      expect(node.expr.kind).toBe('block');
    });

    test.each([
      ['fn (x, x) => x', 'Cannot declare `x` twice.'],
      ['fn (if) => 1', 'Cannot declare `if`: it is a reserved word.'],
      ['fn (...a, b) => 1', 'Unexpected token `,`; expected `)`.'],
      ['fn () {}.x', 'Cannot use a `fn` as an operand without parentheses.'],
      ['fn () { break }', 'Cannot use `break` outside a loop.'],
      ['fn () { continue }', 'Cannot use `continue` outside a loop.']
    ])('rejects `%s`', (text, message) => {
      expect(messageOf(() => FlanParser.parseExpression(text),
        FabrivalSyntaxError)).toContain(message);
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

    test('binds parameters, and a rest parameter to an array', () => {
      const result = evaluate('(fn (a, ...r) => [a, r])(1, 2, 3)');

      const rest = result.getElseNull(1);

      expect(result).toBeInstanceOf(FabricArray);
      expect(result.length).toBe(2);
      expect(result.getElseNull(0).value).toBe(1n);
      expect(rest.length).toBe(2);
      expect([rest.getElseNull(0).value, rest.getElseNull(1).value])
        .toEqual([2n, 3n]);
    });

    test('closes over the environment it is made in', () => {
      expect(run('const k = 7; const f = fn () => k; => f()')).toBe(7n);
    });

    test('can call itself by its name', () => {
      expect(run('const f = fn fact(n) => n <= 1 ? 1 : n * fact(n - 1); '
        + '=> f(10)')).toBe(3628800n);
    });

    test('produces no value from a block without `=>`', () => {
      expect(evaluate('(fn () { 1 })()')).toBeNull();
    });

    test.each([
      ['escape k { const f = fn () { escape k => @out }; f(); => @never }',
        'out'],
      ['while (true) { (fn () { break => @done })() }', 'done'],
      ['{ const each = fn (f) => f(); '
        + '=> while (true) { each(fn () { break => @passed }) } }', 'passed']
    ])('escapes out of the function: `%s`', (text, name) => {
      expect(evaluate(text).string).toBe(name);
    });

    test('ends an escape which has finished with an error', () => {
      const text =
        '{ const late = escape k { => fn () { escape k => 1 } }; => late() }';

      expect(messageOf(() => evaluate(text), FabrivalRuntimeError))
        .toContain('Cannot escape: its `escape` has finished.');
    });

    test.each([
      ['(fn f(x) => x)(1, 2)', 'Function `f` takes 1 argument; got 2.'],
      ['(fn (x, y) => x)(1)', 'Function takes 2 arguments; got 1.'],
      ['(fn g(a, ...r) => r)()', 'Function `g` takes at least 1 argument; got 0.']
    ])('rejects the wrong count: `%s`', (text, message) => {
      expect(messageOf(() => evaluate(text), FabrivalRuntimeError))
        .toContain(message);
    });
  });
});
