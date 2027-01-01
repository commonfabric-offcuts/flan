import { FabricInt, FabricString } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, Call, FlanAst, FreeVariables, If, Literal, Loop, VarId, VarRef
} from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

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
 * Makes a print sink which records the strings printed with it.
 *
 * @returns {{ printed: Array<string>, sink: object }} The strings printed,
 *   and the sink.
 */
const makeSink = () => {
  const printed = [];

  return {
    printed,
    sink: Object.freeze({
      printStr:   (text) => { printed.push(text); },
      printValue: () => null
    })
  };
};

/**
 * Evaluates an expression in a new vat's standard global environment, giving
 * the JS value of the result, or `null` for `void`.
 *
 * @param {string} text The expression.
 * @param {*} [stdout] The vat's `stdout` sink, if any.
 * @returns {*} The result.
 */
const run = (text, stdout = undefined) => {
  const vat    = new Vat(
    StandardImports.of((stdout === undefined) ? {} : { stdout }));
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

describe('Loop', () => {
  describe('constructor', () => {
    test('makes a node with an expression', () => {
      const expr = Block.of([]);
      const node = Loop.of(expr);

      expect(node.kind).toBe('loop');
      expect(node.expr).toBe(expr);
      expect(node.span).toBeNull();
    });

    test('is the pickle `core.flan.ast.Loop@1` with the field', () => {
      const node = Loop.of(Literal.of(new FabricInt(1n)));

      expect(node.tag.string).toBe('core.flan.ast.Loop@1');
      const payload = /** @type {*} */ (node.payload);

      expect([...payload.keys()]).toEqual(['expr']);
      expect(FlanAst.isExpression(node)).toBe(true);
    });

    test('throws for an expression that is not an expression node', () => {
      // @ts-expect-error: Deliberately not an expression.
      expect(() => Loop.of(123)).toThrow(FlanArgError);
    });

    test('survives `withoutSpans()`', () => {
      const node = Loop.of(Block.of([]), { start: 0, length: 3 });
      const bare = FlanAst.withoutSpans(node);

      expect(bare).toBeInstanceOf(Loop);
      expect(bare.span).toBeNull();
    });
  });

  describe('free variables', () => {
    test('are those of its expression', () => {
      const node = Loop.of(VarRef.of('a'));

      expect([...FreeVariables.of(node)]).toEqual(['a']);
    });

    test('of a `while` exclude the breakers it binds', () => {
      const node = FlanParser.parseExpression('while (a) { break b }');

      expect([...FreeVariables.of(node)].sort()).toEqual(['a', 'b']);
    });
  });

  describe('evaluation', () => {
    test('repeats until an escape ends it', () => {
      const { printed, sink } = makeSink();
      const body = Block.of([
        Call.of(VarRef.of('stdout'), 'printStr',
          [Literal.of(new FabricString('a'))]),
        Call.of(VarRef.of(VarId.ofBreaker('k')), 'break',
          [Literal.of(new FabricInt(5n))])
      ]);
      const loop = Block.of([], Loop.of(body), null,
        VarId.ofBreaker('k'));
      const vat  = new Vat(StandardImports.of({ stdout: sink }));
      const got  = coreVat.prepareExpression(loop)
        .evaluateElseNull(envOf(vat));

      expect(printed).toEqual(['a']);
      expect(/** @type {*} */ (got).value).toBe(5n);
    });

    test('passes an error in its expression on out', () => {
      const node = Loop.of(FlanParser.parseExpression('[1][@x]'));

      expect(() => coreVat.prepareExpression(node)
        .evaluateElseNull(envOf(new Vat(ImportSources.CORE))))
        .toThrow(FlanRuntimeError);
    });
  });
});

describe('while', () => {
  test('parses to a `Block`, a `Loop`, a `Block`, and an `If`', () => {
    const node = /** @type {Block} */ (
      FlanParser.parseExpression('while (c) { 1 }'));

    expect(node).toBeInstanceOf(Block);
    expect(node.breakerId).toBe(VarId.BREAK);
    expect(node.result).toBeNull();
    expect(node.statements.length).toBe(1);

    const loop = /** @type {Loop} */ (node.statements[0]);
    expect(loop).toBeInstanceOf(Loop);

    const inner = /** @type {Block} */ (loop.expr);
    expect(inner).toBeInstanceOf(Block);
    expect(inner.breakerId).toBe(VarId.CONTINUE);
    expect(inner.result).toBeNull();
    expect(inner.statements.length).toBe(1);

    const test1 = /** @type {If} */ (inner.statements[0]);
    expect(test1).toBeInstanceOf(If);
    expect(/** @type {VarRef} */ (test1.test).id).toBe('c');

    const exit = /** @type {Call} */ (test1.else);
    expect(exit).toBeInstanceOf(Call);
    expect(exit.name).toBe('break');
    expect(/** @type {VarRef} */ (exit.target).id).toBe(VarId.BREAK);
  });

  test('`break` and `continue` are calls of `break` on the breakers', () => {
    const node = FlanParser.parseExpression(
      'while (c) { if (c) { continue } else { break 2 } }');
    const body = /** @type {Block} */ (
      /** @type {If} */ (/** @type {Block} */ (
        /** @type {Loop} */ (/** @type {Block} */ (node).statements[0]).expr)
        .statements[0])
        .then);
    const inner = /** @type {*} */ (body.statements[0]);
    const cont  = /** @type {Call} */ (inner.then.statements[0]);
    const brk   = /** @type {Call} */ (inner.else.statements[0]);

    expect(/** @type {VarRef} */ (cont.target).id).toBe(VarId.CONTINUE);
    expect(cont.args).toEqual([]);
    expect(/** @type {VarRef} */ (brk.target).id).toBe(VarId.BREAK);
    expect(/** @type {*} */ (brk.args).length).toBe(1);
  });

  test('produces `void` when its condition ends it', () => {
    expect(run('while (false) { 1 }')).toBeNull();
  });

  test('produces the value of `break <expr>`', () => {
    expect(run('while (true) { break 3 }')).toBe(3n);
  });

  test('produces `void` from `break` and `break ?void`', () => {
    expect(run('while (true) { break }')).toBeNull();
    expect(run('while (true) { break ?void }')).toBeNull();
    expect(run('while (true) { break void ?? 4 }')).toBe(4n);

    const thenOf = (/** @type {string} */ text) => /** @type {*} */ (
      FlanParser.parseExpression(text)).statements[0].expr.statements[0]
      .then.statements[0];

    // `break` alone calls the breaker with no argument; `break ?void` is
    // an optional argument like any other, whose operand is `void`.
    expect(thenOf('while (true) { break }').args).toEqual([]);
    expect(thenOf('while (true) { break ?void }').staticMessage).toBeNull();
  });

  test('throws for `break ?void` where the `while`\'s value is not used', () => {
    expect(() => run('{ while (true) { break ?void }; => 1 }')).toThrow(
      'Cannot `break` with a value out of a `while` whose value is not used.');
  });

  test('throws for a `break` whose value produces `void`', () => {
    expect(() => run('while (true) { break [][0] }')).toThrow(
      'Cannot use an expression which produces `void` as the value of a '
        + '`break` or `return`.');
  });

  test('evaluates the block again after `continue`', () => {
    const { printed, sink } = makeSink();

    run('block done { while (true) { stdout.printStr("x"); '
      + 'if (true) { break done }; continue } }', sink);
    expect(printed).toEqual(['x']);
  });

  test('inner `break` ends only the inner `while`', () => {
    expect(run('while (true) { const i = while (true) { break 1 }; '
      + 'break i + 1 }'))
      .toBe(2n);
  });

  test('a non-`boolean` condition is the `if` test error', () => {
    expect(messageOf(() => run('while (1) {}'), FlanRuntimeError))
      .toBe('@7+1: A test must be a `Boolean`; got a value of class `Int`.');
  });

  test('`break` and `continue` outside a loop are syntax errors', () => {
    expect(messageOf(() => FlanParser.parseExpression('break'),
      FlanSyntaxError)).toBe('1:1: Cannot use `break` outside a loop.');
    expect(messageOf(() => FlanParser.parseExpression('continue'),
      FlanSyntaxError)).toBe('1:1: Cannot use `continue` outside a loop.');
  });

  test('`continue` with a value is a syntax error', () => {
    expect(messageOf(
      () => FlanParser.parseExpression('while (true) { continue 1 }'),
      FlanSyntaxError))
      .toBe('1:25: Cannot give a value to `continue`.');
    expect(messageOf(
      () => FlanParser.parseExpression('while (true) { continue => 1 }'),
      FlanSyntaxError))
      .toBe('1:25: Cannot give a value to `continue`.');
  });

  test('`break` takes its value directly, not after `=>`', () => {
    expect(run('while (true) { break 2 + 3 }')).toBe(5n);
    expect(run('while (true) { break -1 }')).toBe(-1n);
    expect(run('while (true) { break if (true) { => 7 } else { => 8 } }'))
      .toBe(7n);
    expect(messageOf(
      () => FlanParser.parseExpression('while (true) { break => 1 }'),
      FlanSyntaxError))
      .toBe('1:22: Cannot use a `=>` after `break`: write `break <value>`.');
  });

  test('a line break after `break` ends it, with `void`', () => {
    expect(run('while (true) {\n  break\n}')).toBe(null);
    expect(() => run('while (true) {\n  break\n  5\n}'))
      .toThrow('3:3: Unreachable statement: ');
  });

  test('a `while` is an operand only in parentheses', () => {
    expect(messageOf(
      () => FlanParser.parseExpression('while (false) {}.class'),
      FlanSyntaxError))
      .toBe('1:17: Cannot use a `while` as an operand without parentheses.');
    expect(run('(while (true) { break 4 }).class.name == @Int')).toBe(true);
  });

  test('`while`, `break`, and `continue` are reserved', () => {
    for (const word of ['while', 'break', 'continue']) {
      expect(messageOf(
        () => FlanParser.parseTopLevelProgram(`const ${word} = 1`),
        FlanSyntaxError))
        .toBe(`1:7: Cannot declare \`${word}\`: it is a reserved word.`);
    }
  });
});
