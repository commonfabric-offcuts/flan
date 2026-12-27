import { FabricArray, FabricClass, FabricSymbol } from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Call } from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricError } from '@this/std-core';

import { Environment } from '#p/Environment';
import { Frames } from '#p/Frames';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment with the classes these tests construct bound, as a
 * program would import them.
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => vat.globalEnvironment
  .with('Error', FabricError.CLASS)
  .with('Int',
    /** @type {FabricClass} */ (FabricClass.typeClassForNameElseNull('Int')))
  .with('Value', FabricClass.VALUE);

/**
 * Evaluates a program's text (as `flan --eval` would, without the
 * prelude), giving its Fabric value, or `null` for `void`.
 *
 * @param {string} text The text.
 * @returns {*} The value.
 */
const run = (text) => {
  const vat     = new Vat(StandardImports.of({}));
  const program = FlanParser.parseEvalProgram(text, 'program');

  return coreVat.prepareProgram(program).evaluateElseNull(envOf(vat));
};

/**
 * Gets the error a function throws.
 *
 * @param {function(): *} fn The function.
 * @returns {*} The error.
 */
const thrown = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }

  throw new Error('Did not throw.');
};

describe('parsing `new`', () => {
  test('`new C(a)` is a `Call` of `op new` on the class', () => {
    const node = /** @type {*} */ (FlanParser.parseExpression('new C(1, 2)'));

    expect(node).toBeInstanceOf(Call);
    expect(node.name).toBe(Call.NEW_METHOD);
    expect(node.name).toBe('op new');
    expect(node.target.name).toBe('C');
    expect(node.args.length).toBe(2);
  });

  test('a `new` with a spread or optional argument has a message made at run time', () => {
    for (const text of ['new C(...xs)', 'new C(a, k: ?b)']) {
      const node = /** @type {Call} */ (FlanParser.parseExpression(text));

      expect(node).toBeInstanceOf(Call);
      expect(node.staticMessage).toBeNull();
      expect(node.name).toBe(Call.NEW_METHOD);
    }
  });

  test('a parenthesized class, and what follows the `)`', () => {
    const paren = /** @type {*} */ (FlanParser.parseExpression('new (c)(1)'));
    const after = /** @type {*} */ (FlanParser.parseExpression('new C(1).x'));

    expect(paren.name).toBe('op new');
    expect(paren.target.name).toBe('c');
    expect(after.name).toBe('get x');
    expect(after.target.name).toBe('op new');
  });

  test.each`
    text                | message
    ${'new'}            | ${/must be followed by a class/}
    ${'new 5()'}        | ${/must be followed by a class/}
    ${'new if (x) {}'}  | ${/must be followed by a class/}
    ${'new C'}          | ${/must give its class's arguments in parentheses/}
    ${'new a.b(1)'}     | ${/class must be a name or be in parentheses/}
    ${'new a[1](1)'}    | ${/class must be a name or be in parentheses/}
    ${'const new = 1'}  | ${/`new`: it is a reserved word/}
  `('throws for $text', ({ text, message }) => {
    const error = thrown(() => FlanParser.parseEvalProgram(text, 'program'));

    expect(error).toBeInstanceOf(FlanSyntaxError);
    expect(error.message).toMatch(message);
  });
});

describe('`new Error(...)`', () => {
  test('makes an `Error` from a problem', () => {
    const result = run('new Error(#a@1(1))');

    expect(result).toBeInstanceOf(FabricError);
    expect(result.problem.tag).toEqual(new FabricSymbol('a@1'));
    expect(result.cause).toBeNull();
  });

  test('takes a cause and a stack', () => {
    const result = run(
      'new Error(#a@1(1), cause: new Error(#c@1(2)), stack: [])');

    expect(result.cause).toBeInstanceOf(FabricError);
    expect(result['_model_get stack']()).toEqual(new FabricArray([]));
  });

  test('captures the stack at the `new`', () => {
    const stack = run('fn f() { return new Error(#a@1(1)) }\n=> f().stack');
    const startOf = (/** @type {number} */ i) =>
      stack.getElseNull(i).getElseNull('span').getElseNull('start').value;

    expect(stack.length).toBe(2);
    expect(startOf(0)).toBe(16n);
    expect(startOf(1)).toBe(40n);
  });

  test('is the method call `Error."op new"(...)`', () => {
    const result = run('Error."op new"(#a@1(1))');

    expect(result).toBeInstanceOf(FabricError);
  });

  test('makes the same `Error` a braced `throw` does', () => {
    const viaNew   = run('new Error(#a@1(1), stack: [])');
    const viaThrow = run(
      'try { throw { #a@1(1), stack: [] } } catch (e) { => e }');

    expect(viaThrow.problem).toEqual(viaNew.problem);
    expect(viaThrow['_model_get stack']())
      .toEqual(viaNew['_model_get stack']());
  });

  test.each`
    text                                   | message
    ${'new Error()'}                       | ${/takes 1 argument; got 0/}
    ${'new Error(#a@1(1), #b@1(1))'}       | ${/takes 1 argument; got 2/}
    ${'new Error(1)'}                      | ${/must be a `Pickle`; got a value of class `Int`/}
    ${'new Error(#a@1(1), cause: 1)'}      | ${/`cause` must be an `Error`; got a value of class `Int`/}
    ${'new Error(#a@1(1), stack: 1)'}      | ${/`stack` must be an `Array`; got a value of class `Int`/}
    ${'new Error(#a@1(1), nope: 1)'}       | ${/does not take the keyword argument `nope`/}
  `('throws for $text', ({ text, message }) => {
    const error = thrown(() => run(text));

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.message).toMatch(message);
  });

  test('a wrong argument is catchable', () => {
    const result = run('try { new Error(1) } catch (e) { => e.problem.tag }');

    expect(result).toEqual(new FabricSymbol('core.problem.ArgWrongClass@1'));
  });
});

describe('a `new` of what makes no instance', () => {
  test('a class with no constructor is not constructable', () => {
    for (const cls of ['Int', 'Value']) {
      const error = thrown(() => run(`new ${cls}()`));

      expect(error.problem).toEqual(
        { name: 'NotConstructable', facts: { className: cls } });
    }
  });

  test('a value which is not a class is not a class', () => {
    const data   = thrown(() => run('new (5)()'));
    const object = thrown(() => run('new (fn f() => 1)()'));

    expect(data.problem).toEqual(
      { name: 'NotAClass',
        facts: { className: 'Int', operator: 'new' } });
    expect(object.problem).toEqual(
      { name: 'NotAClass',
        facts: { className: 'Function', operator: 'new' } });
    expect(object.message).toMatch(
      /Cannot use `new` with a value of class `Function`/);
  });
});

describe('`Frames.iotaFactoryElseNull()`', () => {
  test('is `null` outside an evaluation', () => {
    expect(Frames.iotaFactoryElseNull()).toBeNull();
  });

  test('is restored after an evaluation', () => {
    run('new Error(#a@1(1))');
    expect(Frames.iotaFactoryElseNull()).toBeNull();
    expect(Frames.state.iotaFactory).toBeNull();
  });
});
