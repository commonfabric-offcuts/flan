import { FabricFunction, FabricInt } from '@this/data-model';
import {
  FabrivalArgError, FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';
import {
  Block, FlanAst, FreeVariables, Function, FunctionDefs, Literal,
  StatementSequence, VarDef, VarRef
} from '@this/flan-ast';
import { FlanRuntime, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/** @typedef {import('@this/flan-ast').Function} FlanFunction */

/**
 * The depth to which recursion is guaranteed (see the manual's `limits.md`,
 * "Recursion depth").
 */
const DEPTH = 400;

/**
 * Evaluates a block's text, without its braces, in a new vat's standard
 * global environment, giving the result, or `null` for `void`.
 *
 * @param {string} text The block's statements.
 * @returns {*} The result.
 */
const run = (text) => {
  const vat = new Vat();

  return FlanRuntime.prepareExpression(FlanParser.parseBlock(text))
    .evaluateElseNull(vat.globalEnvironment);
};

/**
 * Evaluates a statement sequence in a new vat's standard global environment,
 * giving each result, or `null` for one which produces `void`.
 *
 * @param {string} text The statements.
 * @returns {Array<*>} The results.
 */
const runList = (text) => {
  const vat = new Vat();

  return [...FlanRuntime.prepareStatementSequence(
    FlanParser.parseStatementSequence(text)).results(vat.globalEnvironment)];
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
 * Makes a named function node with no parameters.
 *
 * @param {?string} name The name.
 * @returns {FlanFunction} The node.
 */
const fnNode = (name) => Function.of(name, [], Literal.of(new FabricInt(1n)));

describe('FunctionDefs', () => {
  describe('constructor', () => {
    test('makes a node of named functions', () => {
      const f    = fnNode('f');
      const g    = fnNode('g');
      const node = FunctionDefs.of([f, g]);

      expect(node.kind).toBe('functionDefs');
      expect(node.functions).toEqual([f, g]);
      expect(node.names).toEqual(['f', 'g']);
      expect(node.span).toBeNull();
      expect(FlanAst.isExpression(node)).toBe(false);
    });

    test('is the instance `core.flan.ast.FunctionDefs@1`', () => {
      const node    = FunctionDefs.of([fnNode('f')], { start: 0, length: 9 });
      const payload = /** @type {*} */ (node.payload);

      expect(node.tag.string).toBe('core.flan.ast.FunctionDefs@1');
      expect([...payload.keys()]).toEqual(['functions', 'span']);
    });

    test.each([
      ['not an array', 'x'],
      ['empty', []],
      ['not all functions', [fnNode('f'), VarRef.of('g')]],
      ['an anonymous function', [fnNode(null)]],
      ['two functions of one name', [fnNode('f'), fnNode('f')]]
    ])('rejects functions that are %s', (label_unused, functions) => {
      expect(() => FunctionDefs.of(/** @type {*} */ (functions)))
        .toThrow(FabrivalArgError);
    });

    test('survives `withoutSpans()`', () => {
      const node = FunctionDefs.of([fnNode('f')], { start: 0, length: 9 });
      const bare = FlanAst.withoutSpans(node);

      expect(bare).toBeInstanceOf(FunctionDefs);
      expect(bare.span).toBeNull();
      expect(bare.names).toEqual(['f']);
    });

    test('makes a list or block reject a name declared twice', () => {
      const one  = Literal.of(new FabricInt(1n));
      const defs = FunctionDefs.of([fnNode('f')]);

      expect(() => StatementSequence.of([VarDef.of('f', one), defs]))
        .toThrow(FabrivalArgError);
      expect(() => Block.of([], null, null, null, [VarDef.of('f', one)],
        [fnNode('f')]))
        .toThrow(FabrivalArgError);
      expect(() => Block.of([], null, null, null, [],
        [fnNode('f'), fnNode('f')]))
        .toThrow(FabrivalArgError);
      expect(() => Block.of([], null, null, null, [VarDef.of('g', one)],
        [fnNode('f')])).not.toThrow();
    });
  });

  describe('parsing', () => {
    test('makes each run of function statements one node', () => {
      const list  = FlanParser.parseStatementSequence(
        'fn a() => 1; fn b() => 2\nconst c = 3; fn d() => 4; d()');
      const kinds = list.statements.map((s) => s.kind);

      expect(kinds).toEqual(['functionDefs', 'varDef', 'functionDefs', 'call']);

      const [first, , second] =
        /** @type {Array<FunctionDefs>} */ (list.statements);

      expect(first.names).toEqual(['a', 'b']);
      expect(first.span).toEqual({ start: 0, length: 24 });
      expect(second.names).toEqual(['d']);
    });

    test('makes runs in a block too', () => {
      const block = /** @type {Block} */ (
        FlanParser.parseExpression('{ fn a() => 1; fn b() => 2; => a }'));

      expect(block.funcs.map((f) => f.name)).toEqual(['a', 'b']);
      expect(block.statements).toEqual([]);
    });

    test.each([
      ['in parentheses', '(fn f() => 1)'],
      ['with something after it', '(fn f() => 1)()'],
      ['anonymous', 'fn () => 1']
    ])('keeps a `fn` %s as an expression', (label_unused, text) => {
      const list = FlanParser.parseStatementSequence(text);

      expect(FlanAst.isExpression(list.statements[0])).toBe(true);
    });

    test.each([
      ['fn f() => 1; fn f() => 2', 17],
      ['const f = 1; fn f() => 2', 17],
      ['fn f() => 1; const f = 2', 20],
      ['{ fn f() => 1; f(); fn f() => 2 }', 24]
    ])('rejects `%s`, at the second name', (text, column) => {
      const error = errorOf(() => FlanParser.parseStatementSequence(text),
        FabrivalSyntaxError);

      expect(error.message).toContain('Cannot declare `f` twice.');
      expect([error.line, error.column]).toEqual([1, column]);
    });
  });

  describe('free variables', () => {
    test('bind the run\'s names in all its functions', () => {
      const list = FlanParser.parseStatementSequence(
        'fn a() => [b, c]; fn b() => a; [a, d]');

      expect([...FreeVariables.of(list)]).toEqual(['c', 'd']);
    });

    test('do not bind the names before the run', () => {
      const list = FlanParser.parseStatementSequence(
        'f; fn f() => 1; fn g() => h; const x = 1; fn h() => 2');

      expect([...FreeVariables.of(list)]).toEqual(['f', 'h']);
    });
  });

  describe('evaluation', () => {
    test('binds a function statement\'s name for what follows', () => {
      expect(run('fn sq(x) => x * x; => sq(7)').value).toBe(49n);
    });

    test('yields no result in a statement sequence', () => {
      const results = runList('fn f() => 1; f()');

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
      const result = run('const make = fn (n) { fn get() => n; => get }; '
        + 'const a = make(1); const b = make(2); => [a(), b(), a :==: b]');

      expect(valuesOf(result)).toEqual([1n, 2n, false]);
    });

    test('names a function with its run\'s name', () => {
      const message = messageOf(() => run('fn f(x) => x; => f()'),
        FabrivalRuntimeError);

      expect(message).toContain('Function `f` takes 1 argument; got 0.');
    });
  });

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
