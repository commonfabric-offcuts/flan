import { FabricInt, FabricSymbol } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';
import {
  Block, Call, Escape, FlanAst, FreeVariables, Literal, VarRef
} from '@this/flan-ast';
import { Environment, FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricCore, FabricEscaper } from '@this/std-core';

/**
 * Evaluates an expression in a new vat's standard global environment,
 * giving the JS value of the result, or `null` for no value.
 *
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const run = (text) => {
  const vat    = new Vat();
  const result = FlanRuntime.prepareExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(vat.globalEnvironment);

  return (result === null) ? null : /** @type {*} */ (result).value;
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

describe('Escape', () => {
  describe('constructor', () => {
    test('makes a node with a name and an expression', () => {
      const expr = Block.of([]);
      const node = Escape.of('escape k', expr);

      expect(node.kind).toBe('escape');
      expect(node.name).toBe('escape k');
      expect(node.expr).toBe(expr);
      expect(node.span).toBeNull();
      expect(node.tag).toBe(Escape.TAG);
    });

    test('rejects a non-string name and a non-expression', () => {
      expect(() => Escape.of(/** @type {*} */ (1), Block.of([])))
        .toThrow(FabrivalArgumentError);
      expect(() => Escape.of('k', /** @type {*} */ ('x')))
        .toThrow(FabrivalArgumentError);
    });

    test('gives the name the syntax binds', () => {
      expect(Escape.bindingNameOf('k')).toBe('escape k');
    });
  });

  describe('parsing', () => {
    test('`block <name> { ... }` is an `Escape` of a block', () => {
      const node = /** @type {Escape} */ (
        FlanAst.withoutSpans(FlanParser.parseExpression('block k { => 1 }')));

      expect(node).toBeInstanceOf(Escape);
      expect(node.name).toBe('escape k');
      expect(node.expr).toBeInstanceOf(Block);
    });

    test('`escape <name>` is a call of `escape` with no argument', () => {
      const node = /** @type {Call} */ (/** @type {*} */ (
        FlanParser.parseExpression('block k { escape k }')).expr.statements[0]);

      expect(node).toBeInstanceOf(Call);
      expect(node.name).toBe('escape');
      expect(node.args).toEqual([]);
      expect(node.target).toBeInstanceOf(VarRef);
      expect(/** @type {VarRef} */ (node.target).name).toBe('escape k');
    });

    test('`escape <name> <expr>` passes the expression', () => {
      const node = /** @type {Call} */ (/** @type {*} */ (
        FlanParser.parseExpression('block k { escape k 2 }'))
        .expr.statements[0]);

      expect(node.args.length).toBe(1);
      expect(node.args[0]).toBeInstanceOf(Literal);
    });

    test('`escaper <name>` is a reference to the escaper', () => {
      const node = /** @type {VarRef} */ (FlanParser.parseExpression(
        'escaper k'));

      expect(node).toBeInstanceOf(VarRef);
      expect(node.name).toBe('escape k');
    });

    test('a value follows `escape <name>` directly, ended as a form is', () => {
      const valueCount = (text) => /** @type {*} */ (
        FlanParser.parseExpression(text)).expr.statements[0].args.length;

      expect(valueCount('block k { escape k { a: 1 } }')).toBe(1);
      expect(valueCount('block k { escape k -1 }')).toBe(1);
      expect(valueCount('block k { escape k if (true) { => 1 } }')).toBe(1);
      expect(valueCount('block k { escape k; 1 }')).toBe(0);
      expect(valueCount('block k {\n  escape k\n  1\n}')).toBe(0);
    });

    test('`=>` after `escape <name>` is a syntax error', () => {
      expect(messageOf(
        () => FlanParser.parseExpression('block k { escape k => 1 }'),
        FabrivalSyntaxError))
        .toBe('1:20: Cannot use a `=>` after `escape k`: '
          + 'write `escape k <value>`.');
    });

    test('`block` is reserved', () => {
      expect(messageOf(
        () => FlanParser.parseStatementSequence('const block = 1'),
        FabrivalSyntaxError)).toMatch(/block/);
    });

    test('an escape is not an operand without parentheses', () => {
      expect(messageOf(() => FlanParser.parseExpression('block k {} == 1'),
        FabrivalSyntaxError))
        .toMatch(/Cannot use a `block` as an operand without parentheses/);
      expect(() => FlanParser.parseExpression('(block k {}) == 1'))
        .not.toThrow();
    });

    test('the name is an identifier', () => {
      expect(() => FlanParser.parseExpression('block if {}'))
        .toThrow(FabrivalSyntaxError);
      expect(() => FlanParser.parseExpression('escape {}'))
        .toThrow(FabrivalSyntaxError);
    });
  });

  describe('free variables', () => {
    test('the name is bound in the expression only', () => {
      expect(FreeVariables.of(FlanParser.parseExpression(
        'block k { escape k x }'))).toEqual(['x']);
      expect(FreeVariables.of(FlanParser.parseExpression(
        '[block k {}, escaper k]'))).toEqual(['escape k']);
    });
  });

  describe('evaluation', () => {
    test('produces the expression\'s value when not escaped', () => {
      expect(run('block k { => 1 }')).toBe(1n);
      expect(run('block k {}')).toBeNull();
    });

    test('produces the escaped value, or no value', () => {
      expect(run('block k { escape k 2; => 3 }')).toBe(2n);
      expect(run('block k { escape k; => 3 }')).toBeNull();
    });

    test('escapes from nested forms and to an outer escape', () => {
      expect(run('block k { => [1, escape k 9] }')).toBe(9n);
      expect(run('block a { => [block b { escape a 1 }, 2] }'))
        .toBe(1n);
    });

    test('an inner escape ends only itself', () => {
      expect(run('block a { => [block b { escape b 1 }, 2][0] }'))
        .toBe(1n);
      expect(run('block a { => [block b { escape b 1 }, 2][1] }'))
        .toBe(2n);
    });

    test('a finished escaper cannot escape', () => {
      expect(messageOf(
        () => run('[block k { => escaper k }][0].escape(1)'),
        FabrivalRuntimeError))
        .toMatch(/Cannot escape: its `block` has finished\./);
    });

    test('an error in the expression is not caught', () => {
      expect(messageOf(() => run('block k { => [1][5] }'),
        FabrivalRuntimeError))
        .toMatch(/Index 5 out of range/);
    });

    test('the escaper takes the next `iota`', () => {
      expect(run('block k { => (escaper k).iota.sequence }')).toBe(0n);
      expect(run('block k { => iota().sequence }')).toBe(1n);
    });

    test('needs an environment of a vat', () => {
      const prepared = FlanRuntime.prepareExpression(
        FlanParser.parseExpression('block k {}'));

      expect(() => prepared.evaluateElseNull(Environment.EMPTY))
        .toThrow(FabrivalArgumentError);
    });
  });

  describe('FabricEscaper', () => {
    test('is of class `Escaper`, under `Base`', () => {
      expect(FabricEscaper.CLASS.name).toBe('Escaper');
      expect(FabricEscaper.CLASS.iota.sequence).toBe(-12n);
      expect(/** @type {*} */ (FabricCore.INSTANCE.payload)
        .getElseNull('Escaper'))
        .toBe(FabricEscaper.CLASS);
    });

    test('`escape` throws only what its own `escape` catches', () => {
      const vat = new Vat();
      const one = new FabricEscaper(vat.makeIota());
      const two = new FabricEscaper(vat.makeIota());
      let   thrown;

      try {
        one._model_escape(new FabricInt(5n));
      } catch (e) {
        thrown = e;
      }

      expect(/** @type {*} */ (one.escapeOf(thrown)?.value)?.value).toBe(5n);
      expect(two.escapeOf(thrown)).toBeNull();
      expect(one.escapeOf(new Error('x'))).toBeNull();

      one.finish();
      expect(() => one._model_escape(new FabricSymbol('x')))
        .toThrow(FabrivalRuntimeError);
    });
  });
});
