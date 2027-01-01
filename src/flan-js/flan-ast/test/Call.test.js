import { FabricArray, FabricInt } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { FlanAst, FreeVariables } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Call } from '#x/Call';
import { Literal } from '#x/Literal';
import { Message } from '#x/Message';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';

/** @typedef {import('@this/flan-exec').Vat['globalEnvironment']} Environment */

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

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text));

/**
 * Evaluates the text of an expression.
 *
 * @param {string} text The text.
 * @param {Environment} [env] The environment; by default, a vat's standard
 *   global environment.
 * @returns {*} The result.
 */
const evaluate = (text, env = envOf(new Vat(ImportSources.CORE))) =>
  prepare(text)
    .evaluate(env);

/**
 * Makes a literal of an `int`.
 *
 * @param {bigint} n The `int`'s value.
 * @returns {Literal} The literal.
 */
const int = (n) => Literal.of(new FabricInt(n));

describe('Call', () => {
  test('holds its target, its method name, and its arguments', () => {
    const target = VarRef.of('a');
    const call   = Call.of(target, Call.BRACKET_METHOD, [int(5n)]);

    expect(call.kind).toBe('call');
    expect(call.target).toBe(target);
    expect(call.name).toBe('op []');
    expect(call.span).toBe(null);
    expect(/** @type {*} */ (call.args)[0].value.value).toBe(5n);
    expect(call.argsAreLiterals).toBe(true);
    expect(call.args).toHaveLength(1);
    expect(FreeVariables.of(call)).toStrictEqual(['a']);
    expect(Object.isFrozen(call)).toBe(true);
    expect(call.tag.string).toBe('core.flan.ast.Call@1');
    expect(call.equals(Call.of(VarRef.of('a'), 'op []', [int(5n)]))).toBe(true);
  });

  test('the sugar forms\' method names', () => {
    expect(Call.BRACKET_METHOD).toBe('op []');
    expect(Call.CALL_METHOD).toBe('op ()');
    expect(Call.GETTER_PREFIX).toBe('get ');
  });

  test('its arguments may be any expressions, which are evaluated', () => {
    const key  = FlanParser.parseExpression('k');
    const call = Call.of(VarRef.of('a'), Call.BRACKET_METHOD, [key]);

    expect(/** @type {*} */ (call.args)[0]).toBe(key);
    expect(call.argsAreLiterals).toBe(false);
    expect(FreeVariables.of(call)).toStrictEqual(['a', 'k']);
  });

  test('may have no arguments, as a getter call\'s sugar does', () => {
    const call = Call.of(int(1n), 'get length', []);

    expect(call.name).toBe('get length');
    expect(call.args).toStrictEqual([]);
    expect(call.argsAreLiterals).toBe(true);
    expect(FreeVariables.of(call)).toStrictEqual([]);
  });

  test('holds a span, and a frozen copy of its arguments', () => {
    const args = [int(1n), int(2n)];
    const call = Call.of(int(0n), 'f', args,
      { path: 'p', start: 1, length: 3 });

    expect(call.span).toStrictEqual({ path: 'p', start: 1, length: 3 });
    expect(call.args).toHaveLength(2);
    expect(Object.isFrozen(call.args)).toBe(true);
    expect(call.args).not.toBe(args);
  });

  test('gives a literal message as the `Message` node which says the same', () => {
    const message = Literal.of(evaluate('#.m(1, "b", k: [2])'));
    const call    = new Call(VarRef.of('x'), message);

    expect(call.message).toBe(message);
    expect(call.name).toBe('m');
    expect(call.argsAreLiterals).toBe(true);
    expect(call.args?.map((a) => a.kind)).toEqual(['literal', 'literal']);
    expect(call.keywords?.[0]).toBe('k');
    expect(call.staticMessage).toEqual(Message.of('m',
      [Literal.of(evaluate('1')), Literal.of(evaluate('"b"'))], null,
      ['k', Literal.of(evaluate('[2]'))]));
  });

  test('has no name or arguments where its message is a literal of another class', () => {
    const call = new Call(VarRef.of('x'), Literal.of(evaluate('1')));

    expect(call.name).toBeNull();
    expect(call.args).toBeNull();
    expect(call.keywords).toBeNull();
    expect(call.staticMessage).toBeNull();
  });

  test('throws an argument error for a non-expression among its arguments', () => {
    const def = VarDef.of('s', FlanParser.parseExpression('a'));

    // @ts-expect-error: a `VarDef` for an argument, on purpose
    expect(() => Call.of(VarRef.of('f'), Call.CALL_METHOD, [int(1n), def]))
      .toThrow(FlanArgError);
    // @ts-expect-error: a `VarDef` for the only argument, on purpose
    expect(() => Call.of(VarRef.of('f'), Call.CALL_METHOD, [def]))
      .toThrow(FlanArgError);
    expect(/** @type {Call} */ (FlanParser.parseExpression('f(1, ...a)'))
      .staticMessage).toBeNull();
  });

  test('lists the free variables of its target and arguments, each once', () => {
    const call = Call.of(FlanParser.parseExpression('b.g(a)'), 'f',
      [FlanParser.parseExpression('a'), int(1n)]);

    expect(FreeVariables.of(call)).toStrictEqual(['b', 'a']);
    expect(Object.isFrozen(FreeVariables.of(call))).toBe(true);
  });

  test('throws an argument error for a target which is not an expression', () => {
    // @ts-expect-error: a `VarDef` for a target, on purpose
    expect(() => Call.of(VarDef.of('v', VarRef.of('a')), 'f', []))
      .toThrow(FlanArgError);
    // @ts-expect-error: a value, not a `Literal`, for a target, on purpose
    expect(() => Call.of(new FabricInt(1n), 'f', []))
      .toThrow(FlanArgError);
    // @ts-expect-error: a `VarSet` for a target, on purpose
    expect(() => Call.of(VarSet.of('v', VarRef.of('a')), 'f', []))
      .toThrow(FlanArgError);
  });

  test('throws an argument error for a name which is not a string', () => {
    // @ts-expect-error: a number for a name, on purpose
    expect(() => Call.of(int(1n), 5, [])).toThrow(FlanArgError);
    // @ts-expect-error: `null` for a name, on purpose
    expect(() => Call.of(int(1n), null, [])).toThrow(FlanArgError);
  });

  test('throws an argument error for arguments which are not nodes', () => {
    const notValues = [1n];

    // @ts-expect-error: bigints for arguments, on purpose
    expect(() => Call.of(int(1n), 'f', notValues))
      .toThrow(FlanArgError);
    // @ts-expect-error: a value, not a `Literal`, for an argument, on purpose
    expect(() => Call.of(int(1n), 'f', [new FabricInt(1n)]))
      .toThrow(FlanArgError);
    // @ts-expect-error: `null` for the arguments, on purpose
    expect(() => Call.of(int(1n), 'f', null)).toThrow(FlanArgError);
    // @ts-expect-error: a `VarDef` for an argument, on purpose
    expect(() => Call.of(int(1n), 'f', [VarDef.of('v', VarRef.of('a'))]))
      .toThrow(FlanArgError);
  });
});

describe('the sugar forms, parsed', () => {
  test('a getter call is a call of `get <name>` with no arguments', () => {
    const call = /** @type {Call} */ (FlanParser.parseExpression('a.length'));

    expect(call.kind).toBe('call');
    expect(call.name).toBe('get length');
    expect(call.args).toStrictEqual([]);
    expect(/** @type {VarRef} */ (call.target).name).toBe('a');
    expect(FreeVariables.of(call)).toStrictEqual(['a']);
  });

  test('the bracket form is a call of `op []` with its key', () => {
    const call = /** @type {Call} */ (FlanParser.parseExpression('a[1]'));

    expect(call.name).toBe('op []');
    expect(call.args).toHaveLength(1);
    expect(/** @type {*} */ (call.args)[0].kind).toBe('literal');
  });

  test('a call is a call of `op ()` with its arguments', () => {
    const call = /** @type {Call} */ (FlanParser.parseExpression('f(1, 2)'));

    expect(call.name).toBe('op ()');
    expect(call.args).toHaveLength(2);
    expect(call.target.kind).toBe('varRef');
  });

  test('a method call is a call of the method it names', () => {
    const call = /** @type {Call} */ (FlanParser.parseExpression('a.f(1)'));

    expect(call.name).toBe('f');
    expect(call.args).toHaveLength(1);
    expect(call.target.kind).toBe('varRef');
  });

  test('a chain nests, each call\'s target the call before it', () => {
    const call  = /** @type {Call} */ (FlanParser.parseExpression('a.b[1](2)'));
    const inner = /** @type {Call} */ (call.target);

    expect(call.name).toBe('op ()');
    expect(inner.name).toBe('op []');
    expect(/** @type {Call} */ (inner.target).name).toBe('get b');
    expect(/** @type {Call} */ (inner.target).target.kind).toBe('varRef');
  });

  test('a spelled-out form is the same AST as its sugar', () => {
    // Compared without spans, which cover different text.
    const parsed = (text) =>
      FlanAst.withoutSpans(FlanParser.parseExpression(text));

    expect(parsed('a."get x"()').equals(parsed('a.x'))).toBe(true);
    expect(parsed('a."op []"(1)').equals(parsed('a[1]'))).toBe(true);
    expect(parsed('a."op ()"(1)').equals(parsed('a(1)'))).toBe(true);
  });
});

describe('a call, evaluated', () => {
  test('a bracket form calls its receiver\'s member `_model_op []`', () => {
    expect(evaluate('[5, 6][1]').value).toBe(6n);
    expect(() => evaluate('(1)[0]'))
      .toThrow('Cannot index a value of class `Int`.');
  });

  test('a getter call calls its receiver\'s member `_model_get <name>`', () => {
    expect(evaluate('[1, 2, 3].length').value).toBe(3n);
    expect(() => evaluate('(1)."get x"'))
      .toThrow('Cannot get `."get x"` of a value of class `Int`.');
  });

  test('a method call calls its receiver\'s member `_model_` and its name', () => {
    expect(evaluate('(1)."op :==:"(1)').value).toBe(true);
    expect(() => evaluate('(1).f()'))
      .toThrow('Cannot call `.f()` on a value of class `Int`.');
  });

  test('a spelled-out form reports an error as its sugar does', () => {
    expect(() => evaluate('(1)."get x"()'))
      .toThrow('Cannot get `.x` of a value of class `Int`.');
    expect(() => evaluate('(1)."op []"(0)'))
      .toThrow('Cannot index a value of class `Int`.');
  });

  test('a call calls its receiver\'s member `_model_op ()`, which checks its own count', () => {
    expect(evaluate('(fn f() => 1)."op ()"()').value).toBe(1n);
    expect(() => evaluate('(1)()'))
      .toThrow('Cannot call a value of class `Int`.');
    // Any count reaches the function, whose own check reports it.
    expect(() => evaluate('(fn f() => 1)(1)'))
      .toThrow('Function `f` takes 0 arguments; got 1.');
  });

  test('checks a method\'s argument count against its arity', () => {
    expect(() => evaluate('(1)."op :==:"()'))
      .toThrow('Method `."op :==:"()` takes 1 argument; got 0.');
    expect(() => evaluate('(1)."op :==:"(1, 2)'))
      .toThrow('Method `."op :==:"()` takes 1 argument; got 2.');
  });

  test('evaluates its arguments in the environment, values as they are', () => {
    const env = coreVat.globalEnvironment.with('a', new FabricInt(2n));

    expect(evaluate('[1, 2, 3][a]', env).value).toBe(3n);
    expect(evaluate('(2)."op :==:"(a)', env).value).toBe(true);
  });

  test('places a spread\'s elements among the arguments, counting them first', () => {
    const env = envOf(new Vat(ImportSources.CORE))
      .with('a', /** @type {FabricArray} */ (evaluate('[2, 3]')));

    expect(evaluate('intrinsics."infix :==:"(...a)', env).value).toBe(false);
    expect(evaluate('(1)."op :==:"(...[1])').value).toBe(true);
    expect(() => evaluate('(1)."op :==:"(1, ...a)', env))
      .toThrow('Method `."op :==:"()` takes 1 argument; got 3.');
  });

  test('an argument which produces `void` is an error naming its place', () => {
    const env = envOf(new Vat(ImportSources.CORE));

    expect(() => evaluate('[1][intrinsics.iota().name]', env))
      .toThrow('Cannot use an expression which produces `void` as a bracket key.');
    expect(() => evaluate('(fn f(x) => x)(intrinsics.iota().name)', env))
      .toThrow('Cannot use an expression which produces `void` as a call argument.');
    expect(() => evaluate('(1)."op :==:"(intrinsics.iota().name)', env))
      .toThrow('Cannot use an expression which produces `void` as a method argument.');
  });
});
