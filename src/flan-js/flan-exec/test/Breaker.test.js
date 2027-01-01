import { FabricInt, FabricSymbol } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, Call, FlanAst, FreeVariables, Literal, VarId, VarRef
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { CoreSources } from '@this/std-builtins';
import { FabricBreaker, FabricIntrinsics } from '@this/std-core';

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

/**
 * Evaluates an expression in a new vat's standard global environment,
 * giving the JS value of the result, or `null` for `void`.
 *
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const run = (text) => {
  const vat    = new Vat(ImportSources.CORE);
  const result = coreVat.prepareExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(envOf(vat));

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

describe('a block with a breaker', () => {
  describe('constructor', () => {
    test('makes a block whose breaker has an id', () => {
      const node = Block.of([], null, null, VarId.ofBreaker('k'));

      expect(node.kind).toBe('block');
      expect(node.breakerId).toBe(VarId.ofBreaker('k'));
      expect(node.statements).toEqual([]);
      expect(node.result).toBeNull();
      expect(node.span).toBeNull();
      expect(node.tag).toBe(Block.TAG);
      expect(/** @type {*} */ (node.payload).getElseNull('breakerId'))
        .toBe(VarId.ofBreaker('k'));
    });

    test('a block with no breaker has none, and no such field', () => {
      const node = Block.of([]);

      expect(node.breakerId).toBeNull();
      expect(/** @type {*} */ (node.payload).getElseNull('breakerId'))
        .toBeNull();
    });

    test('throws for a breaker id which is not a `VarId`', () => {
      for (const id of [1, 'k']) {
        expect(() => Block.of([], null, null, /** @type {*} */ (id)))
          .toThrow(FlanArgError);
      }
    });
  });

  describe('parsing', () => {
    test('`block <name> { ... }` is a block with a breaker', () => {
      const node = /** @type {Block} */ (
        FlanAst.withoutSpans(FlanParser.parseExpression('block k { => 1 }')));

      expect(node).toBeInstanceOf(Block);
      expect(node.breakerId).toBe(VarId.ofBreaker('k'));
      expect(node.result).toBeInstanceOf(Literal);
    });

    test('`break <name>` calls `break` with no argument', () => {
      const node = /** @type {Call} */ (/** @type {*} */ (
        FlanParser.parseExpression('block k { break k }'))
        .statements[0]);

      expect(node).toBeInstanceOf(Call);
      expect(node.name).toBe('break');
      expect(node.args).toEqual([]);
      expect(node.target).toBeInstanceOf(VarRef);
      expect(/** @type {VarRef} */ (node.target).id).toBe(VarId.ofBreaker('k'));
    });

    test('`break <name> <expr>` passes the expression', () => {
      const node = /** @type {Call} */ (/** @type {*} */ (
        FlanParser.parseExpression('block k { break k 2 }'))
        .statements[0]);

      expect(node.name).toBe('break');
      expect(/** @type {*} */ (node.args).length).toBe(1);
      expect(/** @type {*} */ (node.args)[0]).toBeInstanceOf(Literal);
      expect(/** @type {VarRef} */ (node.target).id).toBe(VarId.ofBreaker('k'));
    });

    test('a named `break` needs no loop, and works in one', () => {
      expect(() => FlanParser.parseExpression('block k { break k 1 }'))
        .not.toThrow();
      expect(run('block k { while (true) { break k 1 } }')).toBe(1n);
      expect(run('block k { while (true) { break }; => 3 }'))
        .toBe(3n);
    });

    test('a name after `break` is a block\'s only if a `block` around has it',
      () => {
        const loopBreakOf = (/** @type {string} */ text) => /** @type {*} */ (
          FlanParser.parseExpression(text)).statements[0].expr.statements[0]
          .then.statements[0];

        const named = loopBreakOf('while (true) { block k { break k } }')
          .statements[0];

        expect(named.target.id).toBe(VarId.ofBreaker('k'));
        expect(named.args).toEqual([]);

        const loop = loopBreakOf('while (true) { break k }');

        expect(loop.target.id).toBe(VarId.BREAK);
        expect(loop.args[0]).toBeInstanceOf(VarRef);
        expect(loop.args[0].id).toBe('k');
      });

    test('the innermost `block` of a name is the one broken', () => {
      expect(run('block k { => (block k { break k 1 }) + 10 }')).toBe(11n);
      expect(run('block k { => (block j { const x = block k { break k 1 }; '
        + 'break j x + 2 }) + 10 }')).toBe(13n);
    });

    test.each`
      text                                    | hint
      ${'block k { break (k) }'}              | ${true}
      ${'block k { block j { break (k) } }'}  | ${true}
      ${'block k { fn () { break (k) } }'}    | ${true}
      ${'block k { break (k); 1 }'}           | ${true}
      ${'block k { break j }'}                | ${false}
      ${'block k { break (k) + 1 }'}          | ${false}
      ${'block k { break (k).class }'}        | ${false}
      ${'block k { [1]; continue }'}          | ${false}
      ${'break k'}                            | ${false}
    `('a `break` outside a loop in $text: hint $hint', ({ text, hint }) => {
      const message = messageOf(
        () => FlanParser.parseExpression(text), FlanSyntaxError);

      expect(message).toMatch(/outside a loop/);
      expect(message.includes('to break the block `k`')).toBe(hint);
    });

    test('the hint names the forms without `=>`', () => {
      expect(messageOf(
        () => FlanParser.parseExpression('block k { break (k) }'),
        FlanSyntaxError))
        .toBe('1:11: Cannot use `break` outside a loop; to break the block '
          + '`k`, write `break k <value>` or `break k`.');
    });

    test('a `=>` after a named `break`\'s name is an error', () => {
      expect(messageOf(
        () => FlanParser.parseExpression('block k { break k => 1 }'),
        FlanSyntaxError))
        .toBe('1:19: Cannot use a `=>` after `break k`: write '
          + '`break k <value>`.');
    });

    test.each`
      text                                             | at
      ${'{ const k = 1; => block k { => 2 } }'}        | ${'1:25'}
      ${'block k { const k = 1; => k }'}               | ${'1:17'}
      ${'block k { let ?k; => 1 }'}                    | ${'1:16'}
      ${'block k { fn f(k) => k; => 1 }'}              | ${'1:16'}
      ${'block k { fn f(...k) => k; => 1 }'}           | ${'1:19'}
      ${'block k { fn f(...: k) => k; => 1 }'}         | ${'1:21'}
      ${'block k { fn k() => 1; => 2 }'}               | ${'1:14'}
      ${'block k { => fn k() => 1 }'}                  | ${'1:17'}
      ${'block k { class k {}; => 2 }'}                | ${'1:17'}
      ${'block k { => try { 1 } catch (k) { 2 } }'}    | ${'1:31'}
      ${'fn (k) => block k { => 1 }'}                  | ${'1:17'}
      ${'fn (k) => fn () => block k { => 1 }'}         | ${'1:26'}
      ${'block k { => fn () { const k = 1; return k } }'}  | ${'1:28'}
    `('a name both a block\'s and a variable\'s in scope: $text', ({ text, at }) => {
      expect(messageOf(
        () => FlanParser.parseExpression(text), FlanSyntaxError))
        .toBe(`${at}: Cannot use \`k\` as both a block's name and a `
          + 'variable\'s name where both are in scope.');
    });

    test('a name may be a block\'s and a variable\'s apart', () => {
      expect(run('{ const f = fn (k) => k + 1; => block k { break k f(1) } }'))
        .toBe(2n);
      expect(run('{ block k { break k }; const k = 3; => k }')).toBe(3n);
      expect(run('{ const f = fn () { const k = 1; return k }; '
        + '=> block k { break k f() } }')).toBe(1n);
    });

    test('`breaker <name>` is a reference to the breaker', () => {
      const node = /** @type {VarRef} */ (FlanParser.parseExpression(
        'breaker k'));

      expect(node).toBeInstanceOf(VarRef);
      expect(node.id).toBe(VarId.ofBreaker('k'));
    });

    test('a value follows `break <name>` directly, or none', () => {
      const valueCount = (text) => /** @type {*} */ (
        FlanParser.parseExpression(text)).statements[0].args.length;

      expect(valueCount('block k { break k { a: 1 } }')).toBe(1);
      expect(valueCount('block k { break k -1 }')).toBe(1);
      expect(valueCount('block k { break k (1) }')).toBe(1);
      expect(valueCount('block k { break k + 1 }')).toBe(1);
      expect(valueCount('block k { break k if (true) { => 1 } }'))
        .toBe(1);
      expect(valueCount('block k { break k void ?? 1 }')).toBe(1);
      expect(valueCount('block k { break k; }')).toBe(0);
      expect(valueCount('block k {\n  break k\n}')).toBe(0);
      expect(() => valueCount('block k {\n  break k\n  1\n}'))
        .toThrow('3:3: Unreachable statement: ');
    });

    test('`escape` and `escaper` are not reserved; `breaker` is', () => {
      expect(run(
        '{ const escape = 1; const escaper = 2; => escape + escaper }'))
        .toBe(3n);
      expect(messageOf(
        () => FlanParser.parseTopLevelProgram('const breaker = 1'),
        FlanSyntaxError)).toMatch(/breaker/);
    });

    test('`block` is reserved', () => {
      expect(messageOf(
        () => FlanParser.parseTopLevelProgram('const block = 1'),
        FlanSyntaxError)).toMatch(/block/);
    });

    test('a named block is not an operand without parentheses', () => {
      expect(messageOf(() => FlanParser.parseExpression('block k {} == 1'),
        FlanSyntaxError))
        .toMatch(/Cannot use a `block` as an operand without parentheses/);
      expect(() => FlanParser.parseExpression('(block k {}) == 1'))
        .not.toThrow();
    });

    test('the name is an identifier', () => {
      expect(() => FlanParser.parseExpression('block if {}'))
        .toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseExpression('breaker {}'))
        .toThrow(FlanSyntaxError);
    });
  });

  describe('free variables', () => {
    test('a breaker is not one, whatever its block\'s name', () => {
      expect(FreeVariables.of(FlanParser.parseExpression(
        'block k { break k x }'))).toEqual(['x']);
      expect(FreeVariables.of(FlanParser.parseExpression(
        '[block k {}, breaker k, k]'))).toEqual(['k']);
    });
  });

  describe('evaluation', () => {
    test('produces the expression\'s value when not escaped', () => {
      expect(run('block k { => 1 }')).toBe(1n);
      expect(run('block k {}')).toBeNull();
    });

    test('produces the escaped value, or `void`', () => {
      expect(run('block k { if (true) { break k 2 }; => 3 }')).toBe(2n);
      expect(run('block k { if (true) { break k }; => ?3 }')).toBeNull();
    });

    test('breaks from nested forms and to an outer block', () => {
      expect(run('block k { => [1, break k 9] }')).toBe(9n);
      expect(run('block a { => [block b { break a 1 }, 2] }'))
        .toBe(1n);
    });

    test('an inner `break` ends only its own block', () => {
      expect(run('block a { => [block b { break b 1 }, 2][0] }'))
        .toBe(1n);
      expect(run('block a { => [block b { break b 1 }, 2][1] }'))
        .toBe(2n);
    });

    test('a finished breaker cannot break', () => {
      expect(messageOf(
        () => run('[block k { => breaker k }][0].break(1)'),
        FlanRuntimeError))
        .toMatch(/Cannot `break`: its block has finished\./);
    });

    test('an error in the expression is not caught', () => {
      expect(messageOf(() => run('block k { => [1][@x] }'),
        FlanRuntimeError))
        .toMatch(/Index must be an `Int`/);
    });

    test('the breaker takes the next `iota`', () => {
      expect(run('{ const before = intrinsics.iota().sequence; => block k { => (breaker k).iota.sequence - before } }')).toBe(1n);
      expect(run(
        '{ const before = intrinsics.iota().sequence; => block k { unused const b = breaker k; => intrinsics.iota().sequence - before } }'))
        .toBe(2n);
    });

    test('a breaker nothing can observe is not made, and takes no `iota`', () => {
      expect(run('{ const before = intrinsics.iota().sequence; => block k { => intrinsics.iota().sequence - before } }')).toBe(1n);
      expect(run('{ const before = intrinsics.iota().sequence; => block k { if (true) { break k (intrinsics.iota().sequence - before) }; => 1 } }'))
        .toBe(1n);
    });

    test('a breaker which a nested function breaks to is made, but takes no `iota`, since no program can reach it', () => {
      expect(run('{ const before = intrinsics.iota().sequence; unused const x = block k { (fn () { break k 1 })() }; => intrinsics.iota().sequence - before }'))
        .toBe(2n);
      expect(run('{ const before = intrinsics.iota().sequence; unused const x = block k { (fn () { (breaker k).break(1) })() }; => intrinsics.iota().sequence - before }'))
        .toBe(2n);
      expect(run('{ const before = intrinsics.iota().sequence; unused const x = block k { => (fn () { => breaker k })().class }; => intrinsics.iota().sequence - before }'))
        .toBe(3n);
    });

    test.each([
      ['break k ?1', 1n],
      ['(breaker k).break(...[1])', 1n],
      ['(breaker k)(*#.break(1))', 1n],
      ['(fn () { break k ?1 })()', 2n],
      ['break k ?(breaker k)', 2n],
      ['(breaker k)(*[#.break()][0])', 2n]
    ])('`%s` takes a number for the breaker only if it refers to it other than to break it', (text, expected) => {
      expect(run(`{ const before = intrinsics.iota().sequence; unused const x = (block k { unused const u = (${text}) }) ?? 0; => intrinsics.iota().sequence - before }`))
        .toBe(expected);
    });

    test('a block with no breaker takes no `iota`', () => {
      expect(run('{ const before = intrinsics.iota().sequence; => { => intrinsics.iota().sequence - before } }')).toBe(1n);
      expect(run('{ const before = intrinsics.iota().sequence; => { unused const a = { => 1 }; => intrinsics.iota().sequence - before } }'))
        .toBe(1n);
    });

    test('needs an environment of a vat', () => {
      const prepared = coreVat.prepareExpression(
        FlanParser.parseExpression('block k { => breaker k }'));

      expect(() => prepared.evaluateElseNull(Environment.EMPTY))
        .toThrow(FlanArgError);
    });
  });

  describe('FabricBreaker', () => {
    test('is of class `Breaker`, under `Any`', () => {
      expect(FabricBreaker.CLASS.name).toBe('Breaker');
      expect(FabricBreaker.CLASS.iota.sequence).toBeLessThan(0n);
      expect(/** @type {*} */ (CoreSources.recordElseNull(
        'base', FabricIntrinsics.STANDARD)).getElseNull('Breaker'))
        .toBe(FabricBreaker.CLASS);
    });

    test('`break` throws only what its own block catches', () => {
      const vat = new Vat(ImportSources.CORE);
      const one = new FabricBreaker(vat.makeIota());
      const two = new FabricBreaker(vat.makeIota());
      let   thrown;

      try {
        one._model_break(new FabricInt(5n));
      } catch (e) {
        thrown = e;
      }

      expect(/** @type {*} */ (one.breakOf(thrown)?.value)?.value).toBe(5n);
      expect(two.breakOf(thrown)).toBeNull();
      expect(one.breakOf(new Error('x'))).toBeNull();

      one.finish();
      expect(() => one._model_break(new FabricSymbol('x')))
        .toThrow(FlanRuntimeError);
    });
  });
});
