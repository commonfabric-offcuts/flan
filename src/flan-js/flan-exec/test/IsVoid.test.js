import { FabricBoolean, FabricInt } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  Call, FlanAst, FreeVariables, IsVoid, Literal, VarRef
} from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

import { Environment } from '#p/Environment';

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

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/**
 * Evaluates an expression in a new vat's standard global environment, with
 * `n` bound to `5` and `v` bound to `void`; a runtime error from it says,
 * in its message, what text its span covers (see `withSpanText()`).
 *
 * @param {string} text The expression.
 * @returns {*} The result's JS value, or `null` for `void`.
 */
const run = (text) => {
  const prepared = withSpanText(text,
    coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));
  const vat      = new Vat(
    StandardImports.of({ stdout: QUIET_SINK, stderr: QUIET_SINK }));
  const result   = prepared.evaluateElseNull(
    envOf(vat).with('n', new FabricInt(5n)).withVoid('v'));

  return (result === null) ? null : /** @type {*} */ (result).value;
};

describe('IsVoid', () => {
  describe('the node', () => {
    test('holds its expression and span', () => {
      const expr = VarRef.of('x');
      const node = IsVoid.of(expr, { start: 0, length: 2 });

      expect(node.kind).toBe('isVoid');
      expect(node.expr).toBe(expr);
      expect(node.span).toEqual({ start: 0, length: 2 });
    });

    test('is the pickle `core.flan.ast.IsVoid@1`', () => {
      const node    = IsVoid.of(Literal.of(new FabricInt(1n)));
      const payload = /** @type {*} */ (node.payload);

      expect(node.tag.string).toBe('core.flan.ast.IsVoid@1');
      expect([...payload.keys()]).toEqual(['expr']);
      expect(FlanAst.isExpression(node)).toBe(true);
    });

    test('takes only an expression', () => {
      expect(() => IsVoid.of(/** @type {*} */ ('x')))
        .toThrow(FlanArgError);
    });

    test('survives `withoutSpans()`', () => {
      const node = IsVoid.of(VarRef.of('x', { start: 1, length: 1 }),
        { start: 0, length: 2 });
      const bare = /** @type {*} */ (FlanAst.withoutSpans(node));

      expect(bare).toBeInstanceOf(IsVoid);
      expect(bare.span).toBeNull();
      expect(bare.expr.span).toBeNull();
    });

    test('refers to the variables its expression does', () => {
      expect([...FreeVariables.of(IsVoid.of(VarRef.of('x')))])
        .toEqual(['x']);
    });

    test('evaluates to whether its expression produces `void`', () => {
      const evaluate = (/** @type {*} */ expr) =>
        coreVat.prepareExpression(IsVoid.of(expr))
          .evaluateElseNull(envOf(new Vat(ImportSources.CORE)));

      expect(evaluate(Literal.of(new FabricInt(1n)))).toBe(FabricBoolean.FALSE);
      expect(evaluate(FlanParser.parseExpression('void')))
        .toBe(FabricBoolean.TRUE);
    });
  });

  describe('the presence test `?`', () => {
    test('parses to `op !` called on an `IsVoid` of the operand', () => {
      const node = /** @type {*} */ (FlanParser.parseExpression('x.y?'));

      expect(node).toBeInstanceOf(Call);
      expect(node.name).toBe('op !');
      expect(node.args).toEqual([]);
      expect(node.span).toEqual({ start: 0, length: 4 });
      expect(node.target).toBeInstanceOf(IsVoid);
      expect(node.target.span).toEqual({ start: 0, length: 4 });
      expect(node.target.expr.kind).toBe('call');
    });

    test.each`
      source                 | expected
      ${'1?'}                | ${true}
      ${'n?'}                | ${true}
      ${'v?'}                | ${false}
      ${'void?'}             | ${false}
      ${'null?'}             | ${true}
      ${'intrinsics.iota().name?'}      | ${false}
      ${'(void?)?'}          | ${true}
      ${'void? ?'}           | ${true}
      ${'v /* c */ ?'}       | ${false}
      ${'!v?'}               | ${true}
      ${'(!true)?'}          | ${true}
      ${'(-n)?'}             | ${true}
      ${'v? == false'}       | ${true}
      ${'n? && v?'}          | ${false}
      ${'v ?? v?'}           | ${false}
      ${'true ? v? : 1'}     | ${false}
      ${'n? ? v? : 1'}       | ${false}
      ${'false ? 1 : n?'}    | ${true}
      ${'true ? -1 : 1'}     | ${-1n}
      ${'true ? [n][0] : 1'} | ${5n}
      ${'1 ?? 2'}            | ${1n}
    `('evaluates $source to $expected', ({ source, expected }) => {
      expect(run(source)).toBe(expected);
    });

    test('evaluates its operand fully', () => {
      const printed = [];
      const vat     = new Vat(StandardImports.of({
        stdout: { printStr: (s) => { printed.push(s); return null; },
          printValue: () => null },
        stderr: QUIET_SINK
      }));
      const result  = coreVat.prepareExpression(
        FlanParser.parseExpression('[stdout.printStr("a")?, stdout.printStr("b")?]'))
        .evaluateElseNull(envOf(vat));

      expect(printed).toEqual(['a', 'b']);
      expect(/** @type {*} */ (result).getElseNull(0))
        .toBe(FabricBoolean.FALSE);
    });

    test('works as the value after `break` or `break <name> =>`', () => {
      expect(run('while (true) { break v? }')).toBe(false);
      expect(run('block k { break k n? }')).toBe(true);
      expect(run('while (true) { break n ? }')).toBe(true);
    });

    test.each`
      source                  | message
      ${'?x'}                 | ${'1:1: Unexpected token `?`; expected an expression.'}
      ${'??x'}                | ${'1:1: Unexpected token `??`; expected an expression.'}
      ${'x? ?? 1'}            | ${'1:4: Cannot mix `?` with `??` without parentheses.'}
      ${'x?.y'}               | ${'1:3: Cannot use `.` after a `?` test without parentheses.'}
      ${'x?[0]'}              | ${'1:3: Cannot use `[` after a `?` test without parentheses.'}
      ${'x?(1)'}              | ${'1:3: Cannot use `(` after a `?` test without parentheses.'}
      ${'x ? 1'}              | ${'1:6: Expected `:`.'}
      ${'while (true) {}?'}   | ${'1:16: Cannot use a `while` as an operand without parentheses.'}
      ${'while (true) { break ? }'} | ${'1:24: Unexpected token `}`; expected an expression.'}
    `('reports $message for $source', ({ source, message }) => {
      expect(() => FlanParser.parseExpression(source)).toThrow(message);
    });

    test.each`
      source             | message
      ${'x?'}            | ${'`x`: Unbound variable: `x`.'}
      ${'[][@x].length?'} | ${'`[][@x]`: Index must be an `Int`; got a value of class `Symbol`.'}
      ${'[v][0]?'}       | ${'`v`: Cannot use an expression which produces `void` as a method argument.'}
    `('reports $message for $source', ({ source, message }) => {
      expect(() => run(source)).toThrow(message);
    });
  });
});
