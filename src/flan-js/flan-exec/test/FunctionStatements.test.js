import { FabricFunction, FabricInt } from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, Function, Literal, VarDef, VarRef
} from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** @typedef {import('@this/flan-ast').Function} FlanFunction */

/**
 * The depth to which recursion is guaranteed (see the manual's `limits.md`,
 * "Recursion depth").
 */
const DEPTH = 256;

/**
 * Evaluates a block's text, without its braces, in a new vat's standard
 * global environment, giving the result, or `null` for `void`.
 *
 * @param {string} text The block's statements.
 * @returns {*} The result.
 */
const run = (text) => {
  const vat = new Vat(ImportSources.CORE);

  return coreVat.prepareExpression(FlanParser.parseBlock(text))
    .evaluateElseNull(vat.globalEnvironment);
};

/**
 * Runs a top-level program in a new vat's standard global environment,
 * giving each result it emits.
 *
 * @param {string} text The statements.
 * @returns {Array<*>} The results.
 */
const runProgram = (text) => {
  const vat = new Vat(ImportSources.CORE);
  /** @type {Array<*>} */
  const results = [];

  coreVat.prepareTopLevelProgram(FlanParser.parseTopLevelProgram(text))
    .run(vat.globalEnvironment, (r) => { results.push(r); });

  return results;
};

/**
 * Gets the JS values of the elements of an array value.
 *
 * @param {*} array The array.
 * @returns {Array<*>} The elements' values.
 */
const valuesOf = (array) =>
  Array.from({ length: array.length },
    (v_unused, i) => array.getElseNull(i).value);

/**
 * Gets the error thrown by a function, and checks its class.
 *
 * @param {function(): *} fn The function.
 * @param {*} errorClass The class the error must be.
 * @returns {*} The error.
 */
const errorOf = (fn, errorClass) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    return e;
  }

  throw new Error('Did not throw.');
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

/**
 * Makes a named function node with no arguments.
 *
 * @param {?string} name The name.
 * @returns {FlanFunction} The node.
 */
const fnNode = (name) => Function.of(name, [], Literal.of(new FabricInt(1n)));

describe('function statements', () => {
  describe('a block\'s `funcs`', () => {
    test('are named functions', () => {
      const f    = fnNode('f');
      const g    = fnNode('g');
      const node = Block.of([], null, null, null, [], [f, g]);

      expect(node.funcs).toEqual([f, g]);
      expect(node.vars).toEqual([]);
      expect(Object.isFrozen(node.funcs)).toBe(true);
      expect([...(/** @type {*} */ (node.payload)).keys()])
        .toEqual(['funcs', 'statements']);
    });

    test.each([
      ['not an array', 'x'],
      ['not all functions', [fnNode('f'), VarRef.of('g')]],
      ['an anonymous function', [fnNode(null)]],
      ['two functions of one name', [fnNode('f'), fnNode('f')]]
    ])('are rejected when %s', (label_unused, funcs) => {
      expect(() => Block.of([], null, null, null, [], /** @type {*} */ (funcs)))
        .toThrow(FlanArgError);
    });

    test('share no name with the block\'s `vars`', () => {
      const one = Literal.of(new FabricInt(1n));

      expect(() => Block.of([], null, null, null, [VarDef.of('f', one)],
        [fnNode('f')]))
        .toThrow(FlanArgError);
      expect(() => Block.of([], null, null, null, [VarDef.of('g', one)],
        [fnNode('f')])).not.toThrow();
    });

    test('survive `withoutSpans()`', () => {
      const node = Block.of([], null, { start: 0, length: 9 }, null, [],
        [Function.of('f', [], Literal.of(new FabricInt(1n)),
          { start: 0, length: 9 })]);
      const bare = FlanAst.withoutSpans(node);

      expect(bare.span).toBeNull();
      expect(bare.funcs[0].span).toBeNull();
      expect(bare.funcs[0].name).toBe('f');
    });
  });

  describe('parsing', () => {
    test('makes each run of function statements a block\'s `funcs`', () => {
      const block = /** @type {*} */ (FlanParser.parseBlock(
        'unused fn a() :: Int => 1; unused fn b() :: Int => 2\n'
        + 'unused const c = 3; fn d() :: Int => 4; d()'));

      expect(block.funcs.map((f) => f.name)).toEqual(['a', 'b']);
      expect(block.statements).toHaveLength(1);

      // The `const` after the run begins a nested block, the last statement,
      // since the text states no result.
      expect(block.result).toBeNull();
      expect(block.statements[0].vars.map((v) => v.name)).toEqual(['c']);
      expect(block.statements[0].funcs.map((f) => f.name)).toEqual(['d']);
      expect(block.statements[0].statements.map((s) => s.kind))
        .toEqual(['call']);
    });

    test('makes runs in a block too', () => {
      const block = /** @type {Block} */ (
        FlanParser.parseExpression('{ fn a() => 1; unused fn b() => 2; => a }'));

      expect(block.funcs.map((f) => f.name)).toEqual(['a', 'b']);
      expect(block.statements).toEqual([]);
    });

    test.each([
      ['in parentheses', '(fn f() => 1)'],
      ['with something after it', '(fn f() => 1)()'],
      ['anonymous', 'fn () => 1']
    ])('keeps a `fn` %s as an expression', (label_unused, text) => {
      const block = FlanParser.parseBlock(text);

      expect(block.funcs).toEqual([]);
      expect(FlanAst.isExpression(block.statements[0])).toBe(true);
    });

    test.each([
      ['fn f() => 1; fn f() => 2', 17],
      ['const f = 1; fn f() => 2', 17],
      ['fn f() => 1; const f = 2', 20],
      ['{ fn f() => 1; f(); fn f() => 2 }', 24]
    ])('rejects `%s`, at the second name', (text, column) => {
      const error = errorOf(() => FlanParser.parseBlock(text),
        FlanSyntaxError);

      expect(error.message).toContain('Cannot declare `f` twice.');
      expect([error.line, error.column]).toEqual([1, column]);
    });
  });

  describe('free variables', () => {
    test('bind the run\'s names in all its functions', () => {
      const block = FlanParser.parseBlock(
        'fn a() => [b, c]; fn b() => a; [a, d]');

      expect([...FreeVariables.of(block)]).toEqual(['c', 'd']);
    });

    test('do not bind the names before the run', () => {
      const block = FlanParser.parseBlock(
        'f; unused fn f() => 1; unused fn g() => h; unused const x = 1; '
        + 'unused fn h() => 2');

      expect([...FreeVariables.of(block)]).toEqual(['f', 'h']);
    });
  });

  describe('evaluation', () => {
    test('binds a function statement\'s name for what follows', () => {
      expect(run('fn sq(x) => x * x; => sq(7)').value).toBe(49n);
    });

    test('emits no result in a top-level program', () => {
      const results = runProgram('fn f() => 1; f()');

      expect(results.map((r) => r.value)).toEqual([1n]);
    });

    test('lets the functions of a run call each other', () => {
      const result = run('fn isEven(n) => (n == 0) ? 1 : isOdd(n - 1); '
        + 'fn isOdd(n) => (n == 0) ? 0 : isEven(n - 1); '
        + '=> [isEven(10), isOdd(10), isEven(7)]');

      expect(valuesOf(result)).toEqual([1n, 0n, 0n]);
    });

    test('binds a function\'s own name to the function itself', () => {
      const result = run('fn f() => f; => [f, f()]');

      expect(result.getElseNull(0)).toBe(result.getElseNull(1));
      expect(result.getElseNull(0)).toBeInstanceOf(FabricFunction);
    });

    test('scopes a block\'s definitions to the block', () => {
      expect(valuesOf(
        run('const f = 1; const g = { fn f() => 2; => f() }; => [f, g]')))
        .toEqual([1n, 2n]);
    });

    test('makes new functions each time the run is evaluated', () => {
      const result = run('const make = fn (n) { fn get() => n; return get }; '
        + 'const a = make(1); const b = make(2); => [a(), b(), a :==: b]');

      expect(valuesOf(result)).toEqual([1n, 2n, false]);
    });

    test('names a function with its run\'s name', () => {
      const message = messageOf(() => run('fn f(x) => x; => f()'),
        FlanRuntimeError);

      expect(message).toContain('Function `f` takes 1 argument; got 0.');
    });
  });

  // The shapes are those of the manual's table, as it writes them, `=>`
  // results included.
  describe(`recursion to ${DEPTH} calls`, () => {
    test.each`
      label                    | text
    ${'a `=>` body'}           | ${'fn f(n) => (n == 0) ? 0 : f(n - 1)'}
    ${'a block body'}          | ${'fn f(n) { => (n == 0) ? 0 : f(n - 1) }'}
    ${'an `if` result'}        | ${'fn f(n) { => if (n == 0) { => 0 } else { => f(n - 1) } }'}
    ${'`return`'}              | ${'fn f(n) { if (n == 0) { return 0 }; return f(n - 1) }'}
    ${'an operand'}            | ${'fn f(n) { if (n == 0) { return 0 }; return 1 + f(n - 1) }'}
    ${'mutual recursion'}      | ${'fn f(n) => (n == 0) ? 0 : g(n - 1); fn g(n) => (n == 0) ? 0 : f(n - 1)'}
    ${'a `const` in an `if`'}  | ${'fn f(n) { if (n != 0) { const m = n - 1; return f(m) }; return 0 }'}
    ${'a call in a `while`'}   | ${'fn f(n) { while (true) { if (n == 0) { return 0 }; return f(n - 1) } }'}
    `('works for $label', ({ text }) => {
      expect(() => run(`${text}; => f(${DEPTH})`)).not.toThrow();
    });
  });
});
