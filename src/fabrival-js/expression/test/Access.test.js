import { FabricInt } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import { Environment, FlanParser } from '@this/expression';

import { Access } from '#p/Access';
import { Part } from '#p/Part';
import { Spread } from '#p/Spread';

describe('Access', () => {
  test('a bracket form holds its key as its one argument and throws an argument error for `.name`', () => {
    const access = Access.bracket('[5]', new FabricInt(5n));

    expect(access.kind).toBe('bracket');
    expect(access.text).toBe('[5]');
    expect(/** @type {FabricInt} */ (access.key).value).toBe(5n);
    expect(access.args).toStrictEqual([access.key]);
    expect(access.argsAreValues).toBe(true);
    expect(access.freeVariables).toStrictEqual([]);
    expect(() => access.name).toThrow(FabrivalArgumentError);
    expect(access.methodName).toBe(Access.BRACKET_METHOD);
    expect(access.methodName).toBe('op []');
    expect(access.member).toBe('_model_op []');
    expect(access.isVariadic).toBe(false);
    expect(Object.isFrozen(access)).toBe(true);
  });

  test('a bracket form may hold a part as its key', () => {
    const key  = new Part('bracketKey', 'k', FlanParser.parseExpression('k'));
    const access = Access.bracket('[k]', key);

    expect(access.key).toBe(key);
    expect(access.argsAreValues).toBe(false);
    expect(access.freeVariables).toStrictEqual(['k']);
  });

  test('a getter call holds its name and throws an argument error for `.key` and `.args`', () => {
    const access = Access.getter('.length', 'length');

    expect(access.kind).toBe('getter');
    expect(access.name).toBe('length');
    expect(access.freeVariables).toStrictEqual([]);
    expect(() => access.key).toThrow(FabrivalArgumentError);
    expect(() => access.args).toThrow(FabrivalArgumentError);
  });

  test('a getter call calls the method `get <name>` with no arguments', () => {
    const access = Access.getter('.length', 'length');

    expect(Access.GETTER_PREFIX).toBe('get ');
    expect(access.methodName).toBe('get length');
    expect(access.member).toBe('_model_get length');
    expect(access.isVariadic).toBe(false);
    expect(access.argValues(Environment.EMPTY)).toStrictEqual([]);
    expect(Access.getter('."get x"', 'get x').methodName).toBe('get get x');
  });

  test('throws an argument error for mismatched parts', () => {
    const one = new FabricInt(1n);

    expect(() => new Access('bracket', '[1]', null, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('bracket', '[1]', null, []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('bracket', '[1]', null, [one, one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('bracket', '[1]', 'x', [one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('getter', '.x', 'x', [one]))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('call', '()', 'op ()', []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('method', '.f()', null, []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Access('other', '', null, null))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a string, on purpose
    expect(() => Access.getter(5, 'x')).toThrow(FabrivalArgumentError);
  });
});

describe('Access.call()', () => {
  test('a call holds its arguments and calls the method `op ()`', () => {
    const one  = new FabricInt(1n);
    const part = new Part('callArgument', 'k', FlanParser.parseExpression('k'));
    const access = Access.call('(1, k)', [one, part]);

    expect(access.kind).toBe('call');
    expect(access.text).toBe('(1, k)');
    expect(() => access.name).toThrow(FabrivalArgumentError);
    expect(access.methodName).toBe(Access.CALL_METHOD);
    expect(access.methodName).toBe('op ()');
    expect(access.member).toBe('_model_op ()');
    expect(access.isVariadic).toBe(true);
    expect(access.args).toStrictEqual([one, part]);
    expect(access.argsAreValues).toBe(false);
    expect(access.hasSpread).toBe(false);
    expect(access.freeVariables).toStrictEqual(['k']);
    expect(() => access.key).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(access)).toBe(true);
  });

  test('a call may have no arguments, or a spread among them', () => {
    const spread = new Spread('argument', '...a', FlanParser.parseExpression('a'));

    expect(Access.call('()', []).args).toStrictEqual([]);
    expect(Access.call('()', []).argsAreValues).toBe(true);
    expect(Access.call('(...a)', [spread]).hasSpread).toBe(true);
  });

  test('the constructor takes no name for a call, and needs its arguments', () => {
    expect(() => new Access('call', '()', 'f', [])).toThrow(FabrivalArgumentError);
    expect(() => new Access('call', '()', null, null)).toThrow(FabrivalArgumentError);
  });
});

describe('Access.method()', () => {
  test('holds its name and frozen arguments and throws an argument error for `.key`', () => {
    const args = [new FabricInt(1n), new FabricInt(2n)];
    const access = Access.method('.f(1, 2)', 'f', args);

    expect(access.kind).toBe('method');
    expect(access.name).toBe('f');
    expect(access.methodName).toBe('f');
    expect(access.member).toBe('_model_f');
    expect(access.isVariadic).toBe(false);
    expect(Access.method('."op ()"()', 'op ()', []).isVariadic).toBe(true);
    expect(access.args).toHaveLength(2);
    expect(Object.isFrozen(access.args)).toBe(true);
    expect(access.args).not.toBe(args);
    expect(access.argsAreValues).toBe(true);
    expect(() => access.key).toThrow(FabrivalArgumentError);
  });

  test('gets its arguments\' values: values as they are, others evaluated', () => {
    const one     = new FabricInt(1n);
    const literal = Access.method('.f(1)', 'f', [one]);
    const env     = Environment.EMPTY.with('a', new FabricInt(2n));
    const part    = new Part('methodArgument', 'a', FlanParser.parseExpression('a'));
    const mixed   = Access.method('.f(1, a)', 'f', [one, part]);
    const key     = Access.bracket('[a]', new Part('bracketKey', 'a',
      FlanParser.parseExpression('a')));

    expect(literal.argValues(Environment.EMPTY)).toBe(literal.args);
    expect(Access.bracket('[1]', one).keyValue(Environment.EMPTY))
      .toBe(one);
    expect(mixed.argValues(env).map((v) => v.value))
      .toStrictEqual([1n, 2n]);
    expect(/** @type {FabricInt} */ (key.keyValue(env)).value)
      .toBe(2n);
  });

  test('places a spread\'s elements among the arguments', () => {
    const spread = new Spread('argument', '...a', FlanParser.parseExpression('a'));
    const access   = Access.method('.f(1, ...a, 4)', 'f',
      [new FabricInt(1n), spread, new FabricInt(4n)]);
    const env    = Environment.EMPTY.with('a', FlanParser.parseExpression('[2, 3]')
      .evaluate(Environment.EMPTY));
    const values = access.argValues(env);

    expect(access.hasSpread).toBe(true);
    expect(access.freeVariables).toStrictEqual(['a']);
    expect(values).toHaveLength(3);
    expect(access.spreadCount(values)).toBe(4);
    expect(access.spreadValues(values).map((v) =>
      /** @type {FabricInt} */ (v).value)).toStrictEqual([1n, 2n, 3n, 4n]);
    expect(Access.method('.f(1)', 'f', [new FabricInt(1n)]).hasSpread)
      .toBe(false);
  });

  test('a bracket form\'s key is not a spread', () => {
    const spread = new Spread('argument', '...a', FlanParser.parseExpression('a'));

    // @ts-expect-error: a `Spread` for a key, on purpose
    expect(() => Access.bracket('[...a]', spread))
      .toThrow(FabrivalArgumentError);
  });

  test('lists the free variables of its arguments, each once', () => {
    const part = (text) =>
      new Part('methodArgument', text, FlanParser.parseExpression(text));
    const access = Access.method('.f(a, 1, b.g(a))', 'f',
      [part('a'), new FabricInt(1n), part('b.g(a)')]);

    expect(access.argsAreValues).toBe(false);
    expect(access.freeVariables).toStrictEqual(['a', 'b']);
    expect(Object.isFrozen(access.freeVariables)).toBe(true);
  });

  test('throws an argument error for non-value arguments and mismatched parts', () => {
    const notValues = [1n];

    // @ts-expect-error: bigints for arguments, on purpose
    expect(() => Access.method('.f(1)', 'f', notValues))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for the arguments, on purpose
    expect(() => Access.method('.f()', 'f', null)).toThrow(FabrivalArgumentError);
    expect(() => new Access('getter', '.f', 'f', []))
      .toThrow(FabrivalArgumentError);
  });
});
