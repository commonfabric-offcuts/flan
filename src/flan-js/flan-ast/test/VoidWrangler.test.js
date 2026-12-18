import { BaseFabricValue, FabricInt } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Call, FlanAst, FreeVariables } from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

import { VoidWrangler } from '#x/VoidWrangler';

/** @typedef {import('@this/flan-exec').Vat['globalEnvironment']} Environment */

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

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/**
 * Makes a vat with both of its streams.
 *
 * @returns {Vat} The vat.
 */
const newVat = () => new Vat(
  StandardImports.of({ stdout: QUIET_SINK, stderr: QUIET_SINK }));

/**
 * Evaluates an expression in a new vat's standard global environment, with
 * `x` bound to `7`. There, `intrinsics.iota().name` produces `void`.
 *
 * @param {string} text The expression.
 * @returns {*} The result, or `null` for `void`.
 */
const run = (text) => prepare(text).evaluateElseNull(
  envOf(newVat()).with('x', new FabricInt(7n)));

/**
 * Gets the `void` wrangler which an expression is.
 *
 * @param {string} text The expression.
 * @returns {VoidWrangler} The `void` wrangler.
 */
const wranglerOf = (text) =>
  /** @type {VoidWrangler} */ (FlanParser.parseExpression(text));

/**
 * Parses a list of statements (a block without braces) which are all
 * expressions.
 *
 * @param {string|Iterator<string>} text The statements.
 * @returns {Array<*>} The expressions.
 */
const expressionsOf = (text) =>
  /** @type {Array<*>} */ (FlanParser.parseBlock(text).statements);

describe('VoidWrangler', () => {
  test('checks its arguments', () => {
    const one = FlanParser.parseExpression('1');
    const two = FlanParser.parseExpression('2');
    const bad = (/** @type {*} */ thing) => thing;

    expect(() => new VoidWrangler([one]))
      .toThrow(FlanArgError);
    expect(() => new VoidWrangler([one, bad(new FabricInt(2n))]))
      .toThrow(FlanArgError);
    expect(() => new VoidWrangler(bad('12')))
      .toThrow(FlanArgError);
    expect(() => new VoidWrangler([one, two], bad('p:0')))
      .toThrow(FlanArgError);
    expect(() =>
      new VoidWrangler([one, two], bad({ path: 'p', start: -1, length: 0 })))
      .toThrow(FlanArgError);
    expect(() =>
      new VoidWrangler([one, two], bad({ path: 1, start: 0, length: 0 })))
      .toThrow(FlanArgError);

    const wrangler = new VoidWrangler([one, two]);

    expect(wrangler.operands).toStrictEqual([one, two]);
    expect(wrangler.span).toBe(null);
    expect(wrangler).toBeInstanceOf(BaseFabricValue);
    expect(Object.isFrozen(wrangler)).toBe(true);
    expect(Object.isFrozen(wrangler.operands)).toBe(true);
    expect(VoidWrangler.OPERATOR).toBe('??');
  });

  test('is what an expression with a `??` is, and its operands are any expressions', () => {
    const expression = FlanParser.parseExpression('x ?? y.z ?? [1][0]');
    const wrangler   = wranglerOf('x ?? y.z ?? [1][0]');

    expect(wrangler).toBeInstanceOf(VoidWrangler);
    expect(expression.kind).toBe('voidWrangler');
    expect(wrangler.operands.map((o) => o.kind))
      .toStrictEqual(['varRef', 'call', 'call']);
    expect(/** @type {VoidWrangler} */ (FlanParser.parseExpression(
      'x ?? y.z ?? [1][0]', 'p')).operands.map((o) => o.span?.start))
      .toStrictEqual([0, 5, 12]);
    expect(FreeVariables.of(expression)).toStrictEqual(['x', 'y']);
    expect(Object.isFrozen(FreeVariables.of(expression))).toBe(true);
  });

  test('may be the target of a call, in parentheses', () => {
    const call = /** @type {Call} */ (FlanParser.parseExpression('(x ?? y).z'));

    expect(call.kind).toBe('call');
    expect(call.target).toBeInstanceOf(VoidWrangler);
    expect(FlanAst.withoutSpans(Call.of(wranglerOf('x ?? y'), 'get z', []))
      .equals(FlanAst.withoutSpans(call))).toBe(true);
  });

  test('lists each variable once, in order of first appearance', () => {
    expect(FreeVariables.of(wranglerOf('b ?? a ?? b[c] ?? a')))
      .toStrictEqual(['b', 'a', 'c']);
    expect(FreeVariables.of(wranglerOf('1 ?? 2'))).toStrictEqual([]);
  });

  test('produces what the first operand to produce a value does', () => {
    expect(run('x ?? 1')?.value).toBe(7n);
    expect(run('intrinsics.iota().name ?? 1')?.value).toBe(1n);
    expect(run('intrinsics.iota().name ?? intrinsics.iota().name ?? x')?.value).toBe(7n);
    expect(run('intrinsics.iota().name ?? 2 ?? 3')?.value).toBe(2n);
    expect(run('stdout.iota.name ?? "no"')?.value).toBe('stdout');
  });

  test('takes `null` and `undefined` as values', () => {
    expect(run('null ?? 1')?.typeName).toBe('null');
    expect(run('undefined ?? 1')?.typeName).toBe('undefined');
    expect(run('false ?? 1')?.value).toBe(false);
  });

  test('produces `void` when no operand does', () => {
    expect(run('intrinsics.iota().name ?? intrinsics.iota().name')).toBeNull();
    expect(run('intrinsics.iota().name ?? intrinsics.iota().name ?? intrinsics.iota().name')).toBeNull();
    expect(() => prepare('intrinsics.iota().name ?? intrinsics.iota().name')
      .evaluate(envOf(newVat())))
      .toThrow('Cannot use an expression which produces `void` as a result.');
  });

  test('evaluates nothing after the operand which produces a value', () => {
    // An `iota` takes the next sequence number as it is made, so the count
    // shows which calls were evaluated.
    expect(run('{ const a = intrinsics.iota().sequence; unused const b = 1 ?? intrinsics.iota(); => intrinsics.iota().sequence - a }')?.value).toBe(1n);
    expect(run('{ const a = intrinsics.iota().sequence; unused const b = intrinsics.iota().name ?? intrinsics.iota().sequence; => intrinsics.iota().sequence - a }')?.value)
      .toBe(3n);
    expect(run('1 ?? missing')?.value).toBe(1n);
    expect(run('intrinsics.iota().name ?? 2 ?? missing.x')?.value).toBe(2n);
  });

  test('leaves an error in the first operand as it is', () => {
    expect(() => run('[1][@x].length ?? 2'))
      .toThrow('`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.');
    expect(() => run('[1][@x].length ?? 2')).not.toThrow(/alternative/);
    expect(() => run('missing ?? 2')).toThrow(FlanRuntimeError);
  });

  test('locates an error in an alternative within that alternative', () => {
    expect(() => run('intrinsics.iota().name ?? [1][@x]')).toThrow(
      '`[1][@x]`: Index must be an `Int`; got a value of class `Symbol`.');
    expect(() => run('intrinsics.iota().name ?? intrinsics.iota().name ?? x.y')).toThrow(
      '`x.y`: Cannot get `.y` of a value of class `Int`.');
    expect(() => run('intrinsics.iota().name ?? x.y ?? 2')).toThrow(
      /^`x\.y`: /);
    expect(() => run('intrinsics.iota().name ??  /* c */ [1][@x] ')).toThrow(
      /^`\[1\]\[@x\]`: /);
  });

  test('is evaluated in the environment it is given', () => {
    expect(() => prepare('x ?? 1').evaluate(coreVat.globalEnvironment))
      .toThrow(FlanRuntimeError);
  });
});

describe('`??` in an expression', () => {
  test('binds looser than what follows an expression', () => {
    expect(run('intrinsics.iota().name ?? [1, 2].length')?.value).toBe(2n);
    expect(run('(intrinsics.iota().name ?? [1, 2]).length')?.value).toBe(2n);
    expect(run('1 ?? 2 .class')?.value).toBe(1n);
    expect(run('(1 ?? 2).class.name')?.typeName).toBe('symbol');
  });

  test('is allowed wherever an expression is', () => {
    const size = (source) => run(source)?.value;

    expect(size('[intrinsics.iota().name ?? 1, 2 ?? 3].length')).toBe(2n);
    expect(size('[intrinsics.iota().name ?? 1, 2 ?? 3][0]')).toBe(1n);
    expect(size('{ a: intrinsics.iota().name ?? 4 }["a"]')).toBe(4n);
    expect(size('[hole * intrinsics.iota().name ?? 2].length')).toBe(2n);
    expect(size('#T@1(intrinsics.iota().name ?? 5).payload')).toBe(5n);
    expect(size('[1, 2][intrinsics.iota().name ?? 1]')).toBe(2n);
    expect(size('[...intrinsics.iota().name ?? [1, 2], 3].length')).toBe(3n);
    expect(size('{ ...intrinsics.iota().name ?? { a: 6 } }["a"]')).toBe(6n);
    expect(size('{ (intrinsics.iota().name ?? "k"): 8 }["k"]')).toBe(8n);
    expect(size('{ const a = intrinsics.iota().sequence; => [...intrinsics.iota().name ?? [], intrinsics.iota()][0].sequence - a }')).toBe(2n);
    expect(size('((intrinsics.iota().name ?? 9))')).toBe(9n);
  });

  test.each`
    source               | message
    ${'1 ??'}            | ${'1:5: Expected an expression.'}
    ${'?? 1'}            | ${'1:1: Unexpected token `??`; expected an expression.'}
    ${'1 ?? ?? 2'}       | ${'1:6: Unexpected token `??`; expected an expression.'}
    ${'[1 ??]'}          | ${'1:6: Unexpected token `]`; expected an expression.'}
    ${'x(1 ??)'}         | ${'1:7: Unexpected token `)`; expected an expression.'}
    ${'1 ?? 2 3'}        | ${'1:8: Unexpected token `3` after the expression.'}
    ${'(1 ?? 2'}         | ${'1:8: Expected `)`.'}
    ${'1 ? 2'}           | ${'1:6: Expected `:`.'}
    ${'1 ? ? 2'}         | ${'1:8: Expected `:`.'}
    ${'{ a: delete ?? 1 }'} | ${'1:13: Unexpected token `??`; expected `,` or `}`.'}
    ${'{ z: 0, "a" ?? "b": 1 }'} | ${'1:13: Unexpected token `??`; expected `:`.'}
  `('reports $message for $source', ({ source, message }) => {
    expect(() => FlanParser.parseExpression(source)).toThrow(message);
  });

  test('ends at a line break in a list, like any expression', () => {
    expect(() => expressionsOf('1 ??\n2'))
      .toThrow('1:5: Expected an expression.');
    expect(() => expressionsOf('1\n?? 2'))
      .toThrow('2:1: Unexpected token `??`; expected an expression.');
    expect(() => expressionsOf('1 ?? // c\n2'))
      .toThrow('1:10: Expected an expression.');
    expect(expressionsOf('(1 ??\n2)\n3 ?? 4; 5')).toHaveLength(3);
    expect(expressionsOf('[1 ??\n2]\nx ?? [\n3\n].length'))
      .toHaveLength(2);
    expect(FlanParser.parseExpression('1 ??\n2')).toBeInstanceOf(VoidWrangler);
  });

  test('reads the same from text delivered a character at a time', () => {
    const text   = 'x ?? y.z ?? [1, 2 ?? 3]';
    const chunks = [...text][Symbol.iterator]();

    const whole  = FlanParser.parseExpression(text, 'p');

    expect(FlanParser.parseExpression(chunks, 'p').equals(whole)).toBe(true);
  });
});
