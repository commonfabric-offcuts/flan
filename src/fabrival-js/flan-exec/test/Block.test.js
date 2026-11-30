import { FabricInt } from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, Literal, VarDef, VarRef
} from '@this/flan-ast';
import { FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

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
 * `x` bound to `7`, giving the JS value of the result, or `null` for no
 * value.
 *
 * @param {string} text The expression.
 * @param {*} [stdout] The vat's `stdout` sink, if any.
 * @returns {*} The result.
 */
const run = (text, stdout = undefined) => {
  const vat    = new Vat((stdout === undefined) ? {} : { stdout });
  const result = FlanRuntime.prepareExpression(FlanParser.parseExpression(text))
    .evaluateElseNull(vat.globalEnvironment.with('x', new FabricInt(7n)));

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

      expect(() => Block.of([def, def])).toThrow(FabrivalArgumentError);
    });

    test('rejects a result which is not an expression', () => {
      const def = VarDef.of('a', Literal.of(new FabricInt(1n)));

      // @ts-expect-error: a declaration for a result, on purpose
      expect(() => Block.of([], def)).toThrow(FabrivalArgumentError);
    });

    test('rejects a non-array of statements', () => {
      // @ts-expect-error: not an array, on purpose
      expect(() => Block.of(null)).toThrow(FabrivalArgumentError);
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
      expect(block.statements.map((s) => s.kind)).toEqual(['varDef', 'varRef']);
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
    `('parses $text as a record, not a block', ({ text }) => {
      expect(FlanParser.parseExpression(text).kind).not.toBe('block');
    });

    test.each`
    text            | message
    ${'{ a }'}      | ${'expected `:`'}
    ${'{ a, b }'}   | ${'expected `:`'}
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
      expect(() => FlanParser.parseStatementSequence('1; => 2'))
        .toThrow('Cannot use a `=>` statement outside a block.');
    });

    test('rejects a missing `}`', () => {
      expect(() => FlanParser.parseExpression('{ 1'))
        .toThrow('Expected `}`.');
    });

    test('rejects two declarations of one name in a block', () => {
      expect(() => FlanParser.parseExpression('{ const a = 1; const a = 2 }'))
        .toThrow(FabrivalSyntaxError);
    });

    test('allows a block to declare a name one around it declares', () => {
      expect(() => FlanParser.parseExpression(
        '{ const a = 1; => { const a = 2; => a } }')).not.toThrow();
    });

    test('ends statements at line breaks', () => {
      expect(run('{ const a = [x,\n  x]\n  => a.length\n}')).toBe(2n);
    });

    test('reads what follows a block in a list as before it', () => {
      const seq = FlanParser.parseStatementSequence('f({ => 1 },\n 2)\nx');

      expect(seq.statements.length).toBe(2);
    });
  });

  describe('evaluation', () => {
    test('produces the result\'s value', () => {
      expect(run('{ const a = x; => [a, a].length }')).toBe(2n);
    });

    test('produces no value without a result', () => {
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
      expect(run('{ const y = { const x = 1; => x }; => x }')).toBe(7n);
    });

    test('lets an inner declaration hide an outer one', () => {
      expect(run('{ const a = 1; => { const a = 2; => a } }')).toBe(2n);
    });

    test('fails with a runtime error from a statement', () => {
      expect(() => run('{ x.f() }')).toThrow(FabrivalRuntimeError);
    });
  });

  describe('free variables', () => {
    test('are those not declared before their use in the block', () => {
      const block = FlanParser.parseExpression('{ const a = b; => [a, c] }');

      expect(FreeVariables.of(block)).toEqual(['b', 'c']);
    });

    test('include a name used before the block declares it', () => {
      const block = FlanParser.parseExpression('{ a; const a = 1 }');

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
});
