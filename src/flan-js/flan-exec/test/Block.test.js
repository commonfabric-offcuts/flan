import { FabricInt } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, Literal, VarDef, VarRef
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

describe('Block', () => {
  describe('constructor', () => {
    test('accepts no statements and no result', () => {
      const block = Block.of([]);

      expect(block.kind).toBe('block');
      expect(block.statements).toEqual([]);
      expect(block.result).toBeNull();
    });

    test('rejects two declarations of one name', () => {
      const def = VarDef.of('a', Literal.of(new FabricInt(1n)));

      expect(() => Block.of([], null, null, null, [def, def]))
        .toThrow(FlanArgError);
    });

    test('rejects a result which is not an expression', () => {
      const def = VarDef.of('a', Literal.of(new FabricInt(1n)));

      // @ts-expect-error: a declaration for a result, on purpose
      expect(() => Block.of([], def)).toThrow(FlanArgError);
    });

    test('rejects a non-array of statements', () => {
      // @ts-expect-error: not an array, on purpose
      expect(() => Block.of(null)).toThrow(FlanArgError);
    });

    test('has `result` in its payload only if it has one', () => {
      const without = Block.of([]);
      const withOne = Block.of([], VarRef.of('x'));

      const payloadOf = (block) =>
        /** @type {import('@this/data-model').FabricRecord} */ (block.payload);

      expect(payloadOf(without).getElseNull('result')).toBeNull();
      expect(payloadOf(withOne).getElseNull('result')).toBe(withOne.result);
    });
  });

  describe('parsing', () => {
    test('parses `{ ...; => e }` to a block with a result', () => {
      const block = /** @type {Block} */ (
        FlanParser.parseExpression('{ const a = 1; x; => a }'));

      expect(block.kind).toBe('block');
      expect(block.vars.map((v) => v.name)).toEqual(['a']);
      expect(block.statements.map((s) => s.kind)).toEqual(['varRef']);
      expect(block.result?.kind).toBe('varRef');
    });

    test('parses a block without `=>` to one with no result', () => {
      const block =
        /** @type {Block} */ (FlanParser.parseExpression('{ x.f() }'));

      expect(block.kind).toBe('block');
      expect(block.result).toBeNull();
    });

    test.each`
    text
    ${'{}'}
    ${'{ a: 1 }'}
    ${'{ "a": 1 }'}
    ${'{ 10: 1 }'}
    ${'{ (x): 1 }'}
    ${'{ ...x }'}
    ${'{ :x }'}
    ${'{ :?x }'}
    `('parses $text as a record, not a block', ({ text }) => {
      expect(FlanParser.parseExpression(text).kind).not.toBe('block');
    });

    test.each`
    text            | message
    ${'{ a }'}      | ${'A record entry needs a `:`; write `:a` for `a: a`.'}
    ${'{ a, b }'}   | ${'A record entry needs a `:`; write `:a` for `a: a`.'}
    ${'{ a: 1, "b" }'} | ${'1:13: Unexpected token `}`; expected `:`.'}
    `('reads $text as a record, a syntax error', ({ text, message }) => {
      expect(() => FlanParser.parseExpression(text)).toThrow(message);
    });

    test('takes a block at an element and a record value', () => {
      expect(run('[{ => 1 }, { a: { => 2 } }].length')).toBe(2n);
      expect(run('{ a: { => 2 } }["a"]')).toBe(2n);
    });

    test('rejects a `=>` statement which is not last', () => {
      expect(() => FlanParser.parseExpression('{ => 1; 2 }'))
        .toThrow('Cannot use a `=>` statement except as the last of a block.');
    });

    test('rejects a `=>` statement outside a block', () => {
      expect(() => FlanParser.parseTopLevelProgram('1; => 2'))
        .toThrow('Cannot use a `=>` statement outside a block.');
    });

    test('rejects a missing `}`', () => {
      expect(() => FlanParser.parseExpression('{ 1'))
        .toThrow('Expected `}`.');
    });

    test('rejects two declarations of one name in a block', () => {
      expect(() => FlanParser.parseExpression('{ const a = 1; const a = 2 }'))
        .toThrow(FlanSyntaxError);
    });

    test('allows a block to declare a name one around it declares', () => {
      expect(() => FlanParser.parseExpression(
        '{ unused const a = 1; => { const a = 2; => a } }')).not.toThrow();
    });

    test('ends statements at line breaks', () => {
      expect(run('{ const a = [x,\n  x]\n  => a.length\n}')).toBe(2n);
    });

    test('reads what follows a block in a list as before it', () => {
      const seq = FlanParser.parseBlock('f({ => 1 },\n 2)\nx');

      expect(seq.statements.length).toBe(2);
    });
  });

  describe('evaluation', () => {
    test('produces the result\'s value', () => {
      expect(run('{ const a = x; => [a, a].length }')).toBe(2n);
    });

    test('produces `void` without a result', () => {
      expect(run('{ x; }')).toBeNull();
    });

    test('evaluates its statements in order, for their effects', () => {
      const { printed, sink } = makeSink();

      expect(run('{ stdout.printStr("a"); stdout.printStr("b") }', sink))
        .toBeNull();
      expect(printed).toEqual(['a', 'b']);
    });

    test('scopes its declarations to itself', () => {
      expect(run('{ const x = 1; => x }')).toBe(1n);
      expect(run('{ unused const y = { const x = 1; => x }; => x }')).toBe(7n);
    });

    test('lets an inner declaration hide an outer one', () => {
      expect(run('{ unused const a = 1; => { const a = 2; => a } }')).toBe(2n);
    });

    test('fails with a runtime error from a statement', () => {
      expect(() => run('{ x.f() }')).toThrow(FlanRuntimeError);
    });
  });

  describe('a result which must produce a value', () => {
    test('is a runtime error where it produces `void`', () => {
      expect(() => run('{ => void }')).toThrow(
        'Cannot use an expression which produces `void` as the result of this block.');
      expect(() => run('block k { => void }')).toThrow(
        /as the result of this block/);
    });

    test('is no error where a `break` with no value leaves it', () => {
      expect(run('block k { break k; => 1 }')).toBeNull();
      expect(run('block k { => (break k) }')).toBeNull();
      expect(run('block k { => { => [1, (break k)] } }')).toBeNull();
      expect(run('block k { => try { => (break k) } catch { => 1 } }'))
        .toBeNull();
    });

    test('is located at the result, past a nested definition', () => {
      expect(() => run('block k { void; const a = 1; => [a][1] }'))
        .toThrow(/^@32\+6: /);
      expect(() => run('block k { void; => { => ?[1][1] } }'))
        .toThrow(/^@19\+14: /);
    });

    test('is located at the block where the result has no span', () => {
      const span = { path: 'p', start: 3, length: 10 };
      const node = Block.of([], Block.of([]), span);

      try {
        coreVat.prepareExpression(node).evaluateElseNull(envOf(coreVat));
        throw new Error('Did not throw.');
      } catch (e) {
        const error = /** @type {*} */ (e);

        expect(error.problem?.name).toBe('VoidUsed');
        expect(error.span).toEqual(span);
      }
    });

    test('is no error where marked `=> ?`', () => {
      expect(run('{ => ?void }')).toBeNull();
      expect(run('block k { break k; => ?1 }')).toBeNull();
      expect(/** @type {*} */ (FlanParser.parseExpression('{ => ?x }'))
        .resultOpt).toBe(true);
      expect(/** @type {*} */ (FlanParser.parseExpression('{ => x }'))
        .resultOpt).toBe(false);
    });

    test('an expression statement cannot be marked', () => {
      expect(() => FlanParser.parseBlock('?1'))
        .toThrow('1:1: Unexpected token `?`; expected an expression.');
    });
  });

  describe('`void` as an expression', () => {
    test('parses to an empty block, spanning the word', () => {
      const node = /** @type {Block} */ (
        FlanParser.parseExpression('void', 'p'));

      expect(node.kind).toBe('block');
      expect(node.statements).toEqual([]);
      expect(node.result).toBeNull();
      expect(node.span?.start).toBe(0);
      expect(node.span?.length).toBe(4);
    });

    test.each`
    text
    ${'{ void }'}
    ${'{ => void }'}
    ${'{ true }'}
    `('parses `$text` as a block', ({ text }) => {
      expect(FlanParser.parseExpression(text).kind).toBe('block');
    });

    test('produces `void`', () => {
      expect(run('void')).toBeNull();
      expect(run('{ => ?void }')).toBeNull();
      expect(run('(void)')).toBeNull();
    });

    test('has `??` give its alternative', () => {
      expect(run('void ?? x')).toBe(7n);
    });

    test('keeps the literal meanings in arrays and records', () => {
      const arr = /** @type {*} */ (
        coreVat.prepareExpression(FlanParser.parseExpression('[hole, 1]'))
          .evaluateElseNull(envOf(new Vat(ImportSources.CORE))));
      const rec = /** @type {*} */ (
        coreVat.prepareExpression(
          FlanParser.parseExpression('{ a: delete }'))
          .evaluateElseNull(envOf(new Vat(ImportSources.CORE))));

      expect(arr.length).toBe(2);
      expect(arr.getElseNull(0)).toBeNull();
      expect(rec.size).toBe(0);
    });

    test.each`
    text
    ${'void.class'}
    ${'[void.class]'}
    ${'[1].f(void)'}
    `('is a runtime error where a value is required: `$text`', ({ text }) => {
      expect(() => run(text)).toThrow(FlanRuntimeError);
    });

    test('is a runtime error as a `const` value', () => {
      expect(() => run('{ unused const a = void; => 1 }'))
        .toThrow(FlanRuntimeError);
    });

    test('is an ordinary `??` operand in an array element', () => {
      expect(() => run('[void ?? 1]')).not.toThrow();
    });

    test('is an ordinary `??` operand in a record value', () => {
      expect(run('{ a: void ?? 1 }[@a]')).toBe(1n);
    });

    test('is a syntax error as a record value or an array element', () => {
      expect(() => run('{ a: void }')).toThrow(FlanSyntaxError);
      expect(() => run('[(void)]')).toThrow(FlanSyntaxError);
    });
  });

  describe('free variables', () => {
    test('are those not declared before their use in the block', () => {
      const block = FlanParser.parseExpression('{ const a = b; => [a, c] }');

      expect(FreeVariables.of(block)).toEqual(['b', 'c']);
    });

    test('include a name used before the block declares it', () => {
      const block = FlanParser.parseExpression('{ a; unused const a = 1 }');

      expect(FreeVariables.of(block)).toEqual(['a']);
    });
  });

  test('survives `withoutSpans()`', () => {
    const block = FlanParser.parseExpression('{ const a = 1; => a }', 'p');
    const plain = FlanAst.withoutSpans(block);

    expect(plain.kind).toBe('block');
    expect(plain.span).toBeNull();
    expect(/** @type {Block} */ (plain).result?.kind).toBe('varRef');
  });

  describe('an optional declaration, `const ?<name>`', () => {
    test('parses to a `VarDef` with `opt`', () => {
      const block = /** @type {*} */ (
        FlanParser.parseExpression('{ unused const ?a = 1; unused const b = 2 }'));

      expect(block.vars[0].opt).toBe(true);
      expect(block.vars[1].opt).toBe(false);
    });

    test.each`
      text                                         | expected
      ${'{ const ?a = void; => a ?? 5 }'}          | ${5n}
      ${'{ const ?a = 1; => a ?? 5 }'}             | ${1n}
      ${'{ const ?a = void; => a? }'}              | ${false}
      ${'{ const ? a = x; => a? }'}                | ${true}
      ${'{ const ?a = void; => ?a }'}              | ${null}
    `('`$text` is $expected', ({ text, expected }) => {
      expect(run(text)).toBe(expected);
    });

    test('binds `void`, which is the usual error where a value is needed', () => {
      expect(() => run('{ const ?a = void; => [a] }')).toThrow(
        'Cannot use an expression which produces `void` as a method argument.');
    });
  });
});
