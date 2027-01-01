import { FabricBoolean, FabricInt } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, If, Literal, VarRef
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
 * Evaluates an expression in a new vat's standard global environment, with
 * `x` bound to `7`, giving the JS value of the result, or `null` for
 * `void`.
 *
 * @param {string} text The expression.
 * @param {*} [stdout] The vat's `stdout` sink, if any.
 * @returns {*} The result.
 */
const run = (text, stdout = undefined) => {
  const vat    = new Vat(
    StandardImports.of((stdout === undefined) ? {} : { stdout }));
  const result = coreVat.prepareExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(envOf(vat).with('x', new FabricInt(7n)));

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

describe('If', () => {
  describe('constructor', () => {
    const t = Literal.of(FabricBoolean.TRUE);
    const v = Block.of([]);

    test('makes a node with a test, a `then`, and an optional `else`', () => {
      const one = If.of(t, v);
      const two = If.of(t, v, v);

      expect(one.kind).toBe('if');
      expect(one.test).toBe(t);
      expect(one.then).toBe(v);
      expect(one.else).toBeNull();
      expect(two.else).toBe(v);
    });

    test('is the pickle `core.flan.ast.If@1` with the fields', () => {
      const node = If.of(t, v, v);

      expect(node.tag.string).toBe('core.flan.ast.If@1');
      /** @type {(n: If) => Array<string>} */
      const keysOf = (n) => {
        const payload = /** @type {*} */ (n.payload);

        return [...payload.keys()];
      };

      expect(keysOf(node)).toEqual(['else', 'test', 'then']);
      expect(keysOf(If.of(t, v))).toEqual(['test', 'then']);
    });

    test('throws for a non-expression in any position', () => {
      // @ts-expect-error: Deliberately not an expression.
      expect(() => If.of(null, v)).toThrow(FlanArgError);
      // @ts-expect-error: Deliberately not an expression.
      expect(() => If.of(t, 'x')).toThrow(FlanArgError);
      // @ts-expect-error: Deliberately not an expression.
      expect(() => If.of(t, v, 1)).toThrow(FlanArgError);
    });

    test('survives `FlanAst.withoutSpans()`', () => {
      const node = /** @type {If} */ (FlanParser.parseExpression(
        'if (a) { => 1 } else { => 2 }', 'program'));
      const bare = /** @type {If} */ (FlanAst.withoutSpans(node));

      expect(bare.kind).toBe('if');
      expect(bare.span).toBeNull();
      expect(bare.test.span).toBeNull();
    });
  });

  describe('parsing', () => {
    test('parses `if` with and without `else`, and `else if`', () => {
      /** @type {(text: string) => If} */
      const parse =
        (text) => /** @type {If} */ (FlanParser.parseExpression(text));
      const one   = parse('if (a) { => 1 }');
      const two   = parse('if (a) { => 1 } else {}');
      const chain = parse('if (a) {} else if (b) {} else {}');

      expect(one).toBeInstanceOf(If);
      expect(one.test).toBeInstanceOf(VarRef);
      expect(one.then).toBeInstanceOf(Block);
      expect(one.else).toBeNull();
      expect(two.else).toBeInstanceOf(Block);
      expect(chain.else).toBeInstanceOf(If);
      expect(/** @type {If} */ (chain.else).else).toBeInstanceOf(Block);
    });

    test('gives spans from the `if` through its last block', () => {
      const node = /** @type {If} */ (FlanParser.parseExpression(
        'if (a) { => 1 } else { => 2 }', 'p'));

      expect(node.span).toEqual({ path: 'p', start: 0, length: 29 });
      expect(node.test.span).toEqual({ start: 4, length: 1 });
    });

    test('takes `{}` after `if (...)` as an empty block', () => {
      const node = /** @type {If} */ (FlanParser.parseExpression('if (a) {}'));

      expect(node.then).toBeInstanceOf(Block);
      expect(/** @type {Block} */ (node.then).statements).toEqual([]);
    });

    test('throws for a line-start `else`, and a stray one', () => {
      const prog = 'if (true) {\n  => 1\n}\nelse {\n  => 2\n}';

      expect(messageOf(() => FlanParser.parseTopLevelProgram(prog),
        FlanSyntaxError))
        .toContain('Cannot use `else` except after the `}` of an `if`, '
          + 'on the same line.');
      expect(() => FlanParser.parseExpression('else {}'))
        .toThrow(FlanSyntaxError);
    });

    test.each`
      text                                 | word
      ${'if (a) {} else {} else {}'}       | ${'else'}
      ${'(if (a) {} else {} else {})'}     | ${'else'}
      ${'if (a) {} catch {}'}              | ${'catch'}
      ${'while (a) {} else {}'}            | ${'else'}
      ${'while (a) {} finally {}'}         | ${'finally'}
      ${'try {} catch {} catch {}'}        | ${'catch'}
      ${'try {} finally {} catch {}'}      | ${'catch'}
      ${'try {} finally {} finally {}'}    | ${'finally'}
      ${'try {} catch {} else {}'}         | ${'else'}
    `('throws for a word which cannot go on with: $text', ({ text, word }) => {
      expect(messageOf(() => FlanParser.parseExpression(text),
        FlanSyntaxError))
        .toContain(`Cannot use \`${word}\` except after the \`}\` of `);
    });

    test.each`
      text
      ${'if (a) {}.x'}
      ${'if (a) {} == 1'}
      ${'1 == if (a) {}'}
      ${'a ?? if (a) {}'}
      ${'!if (a) {}'}
      ${'if (a) {}(1)'}
    `('throws for an `if` as an operand: $text', ({ text }) => {
      expect(messageOf(() => FlanParser.parseExpression(text),
        FlanSyntaxError))
        .toContain('Cannot use an `if` as an operand without parentheses.');
    });

    test('accepts an `if` in parentheses as an operand', () => {
      expect(() => FlanParser.parseExpression('(if (a) {}).x')).not.toThrow();
      expect(() => FlanParser.parseExpression('1 == (if (a) {})'))
        .not.toThrow();
    });

    test.each`
      text
      ${'if a {}'}
      ${'if (a) 1'}
      ${'if (a) {} else 1'}
      ${'const if = 1'}
      ${'const else = 1'}
    `('throws for $text', ({ text }) => {
      expect(() => FlanParser.parseTopLevelProgram(text))
        .toThrow(FlanSyntaxError);
    });
  });

  describe('evaluation', () => {
    test('evaluates the branch the test chooses', () => {
      expect(run('if (true) { => 1 } else { => 2 }')).toBe(1n);
      expect(run('if (false) { => 1 } else { => 2 }')).toBe(2n);
      expect(run('if (x == 7) { => 3 }')).toBe(3n);
    });

    test('produces `void` for a `false` test with no `else`', () => {
      expect(run('if (false) { => 1 }')).toBeNull();
      expect(run('if (true) {}')).toBeNull();
    });

    test('chains `else if`', () => {
      const text = 'if (x == 1) { => 1 } else if (x == 7) { => 7 } '
        + 'else { => 0 }';

      expect(run(text)).toBe(7n);
    });

    test('evaluates only the chosen branch', () => {
      const { printed, sink } = makeSink();

      run('if (true) { stdout.printStr("a") } else { stdout.printStr("b") }',
        sink);
      run('if (false) { stdout.printStr("c") }', sink);
      expect(printed).toEqual(['a']);
      expect(run('if (false) { [1][5] } else { => 1 }')).toBe(1n);
    });

    test('throws for a test which is not a `boolean`, at the test', () => {
      const message = messageOf(() => run('if (1) { => 2 }'),
        FlanRuntimeError);

      expect(message).toContain(
        'A test must be a `Boolean`; got a value of class `Int`.');
    });

    test('throws for a test which produces `void`', () => {
      const message = messageOf(() => run('if ([][0]) { => 2 }'),
        FlanRuntimeError);

      expect(message).toContain(
        'Cannot use an expression which produces `void` as a test.');
    });
  });

  describe('free variables', () => {
    test('are those of the test and both branches', () => {
      const node = FlanParser.parseExpression(
        'if (a) { => b } else { unused const c = 1; => d }');

      expect(FreeVariables.of(node)).toEqual(['a', 'b', 'd']);
    });
  });
});
