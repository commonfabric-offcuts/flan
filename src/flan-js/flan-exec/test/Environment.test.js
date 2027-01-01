import { Fval1Parser } from '@this/codec-fval1';
import { FabricInt } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { VarRef } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Environment } from '#p/Environment';

/** The vat this file's code is prepared in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text));

describe('Environment', () => {
  test('`EMPTY` binds nothing', () => {
    expect(Environment.EMPTY.names).toStrictEqual([]);
    expect(Environment.EMPTY.has('value')).toBe(false);
    expect(() => Environment.EMPTY.lookup('value'))
      .toThrow(FlanArgError);
    expect(() => Environment.EMPTY.lookup('value'))
      .toThrow('No binding for the name `value`.');
    expect(Environment.EMPTY.lookupElseNull('value')).toBeNull();
  });

  test('`fromBindings()` binds each name to its value', () => {
    const one = new FabricInt(1n);
    const two = new FabricInt(2n);
    const env = Environment.fromBindings(
      new Map([['b', one], ['a', two], ['op ==', one]]));

    expect(env.names).toStrictEqual(['a', 'b', 'op ==']);
    expect(env.lookup('a')).toBe(two);
    expect(env.lookup('b')).toBe(one);
    expect(env.lookup('op ==')).toBe(one);
    expect(Environment.fromBindings([]).names).toStrictEqual([]);
    expect(Environment.fromBindings([['a', one], ['a', two]]).lookup('a'))
      .toBe(two);
  });

  test('`fromBindings()` checks each binding', () => {
    const badName  = [[1, new FabricInt(1n)]];
    const badValue = [['a', 1]];

    // @ts-expect-error: a number for a name, on purpose
    expect(() => Environment.fromBindings(badName))
      .toThrow(FlanArgError);
    // @ts-expect-error: a number for a value, on purpose
    expect(() => Environment.fromBindings(badValue))
      .toThrow(FlanArgError);
  });

  test('`with()` makes a new environment and leaves the old one alone', () => {
    const one = Fval1Parser.parseOne('1');
    const two = Fval1Parser.parseOne('[2]');
    const a   = Environment.EMPTY.with('a', one);
    const ab  = a.with('b', two);

    expect(a.names).toStrictEqual(['a']);
    expect(ab.names).toStrictEqual(['a', 'b']);
    expect(Environment.EMPTY.names).toStrictEqual([]);
    expect(a.has('b')).toBe(false);
    expect(ab.has('b')).toBe(true);
    expect(ab.lookup('a')).toBe(one);
    expect(ab.lookup('b')).toBe(two);
    expect(() => a.lookup('b')).toThrow('No binding for the name `b`.');
    expect(a.lookupElseNull('b')).toBeNull();
    expect(ab.lookupElseNull('b')).toBe(two);
  });

  test('`withVoid()` binds a name to `void`', () => {
    const one = new FabricInt(1n);
    const env = Environment.EMPTY.with('a', one).withVoid('b');

    expect(env.names).toStrictEqual(['a', 'b']);
    expect(env.has('b')).toBe(true);
    expect(env.lookupElseNull('b')).toBeNull();
    expect(() => env.lookup('b')).toThrow(FlanArgError);
    expect(env.lookup('a')).toBe(one);
    expect(Object.isFrozen(env)).toBe(true);
  });

  test('`withVoid()` and `with()` replace each other\'s bindings', () => {
    const one     = new FabricInt(1n);
    const voided  = Environment.EMPTY.with('a', one).withVoid('a');
    const revalue = voided.with('a', one);

    expect(voided.names).toStrictEqual(['a']);
    expect(voided.lookupElseNull('a')).toBeNull();
    expect(revalue.lookup('a')).toBe(one);
  });

  test('`withVoid()` checks its name', () => {
    // @ts-expect-error: a number for a name, on purpose
    expect(() => Environment.EMPTY.withVoid(1))
      .toThrow(FlanArgError);
  });

  test('a reference to a name bound to `void` produces `void`', () => {
    const env = Environment.EMPTY.withVoid('a');

    expect(prepare('a').evaluateElseNull(env)).toBeNull();
    expect(prepare('a ?? 1').evaluateElseNull(env)).toEqual(new FabricInt(1n));
    expect(() => prepare('b').evaluateElseNull(env))
      .toThrow('Unbound variable: `b`.');
  });

  test('`withAll()` binds each name, the last of one winning', () => {
    const one = new FabricInt(1n);
    const two = new FabricInt(2n);
    const a   = Environment.EMPTY.with('a', one);
    const all = a.withAll([['b', one], ['a', two], ['b', two]]);

    expect(all.names).toStrictEqual(['a', 'b']);
    expect(all.lookup('a')).toBe(two);
    expect(all.lookup('b')).toBe(two);
    expect(a.names).toStrictEqual(['a']);
    // @ts-expect-error: a number for a value, on purpose
    expect(() => a.withAll([['a', 1]])).toThrow(FlanArgError);
  });

  test('`with()` of a bound name replaces the binding', () => {
    const env = Environment.EMPTY
      .with('a', new FabricInt(1n))
      .with('a', new FabricInt(2n));

    expect(env.names).toStrictEqual(['a']);
    expect(env.lookup('a').value).toBe(2n);
  });

  test('`names` is sorted and frozen', () => {
    const env = Environment.EMPTY
      .with('zed', new FabricInt(1n))
      .with('alpha', new FabricInt(2n));

    expect(env.names).toStrictEqual(['alpha', 'zed']);
    expect(Object.isFrozen(env.names)).toBe(true);
  });

  test('instances are frozen', () => {
    expect(Object.isFrozen(Environment.EMPTY)).toBe(true);
    expect(Object.isFrozen(Environment.EMPTY.with('a', new FabricInt(1n))))
      .toBe(true);
  });

  test('binds a name with `_` in it, as any identifier', () => {
    for (const name of ['_', '__', '_x', 'a_b', 'x_', '_1']) {
      const environment = Environment.EMPTY.with(name, new FabricInt(1n));

      expect(environment.has(name)).toBe(true);
      expect(environment.lookup(name).equals(new FabricInt(1n))).toBe(true);
    }
  });

  test('takes any string as a name', () => {
    const one = new FabricInt(1n);

    for (const name of ['', 'op ==', 'a$b', '1a', 'Tag@1', 'a-b', 'const',
      'void', 'x"y', 'two\nlines']) {
      const environment = Environment.EMPTY.with(name, one);

      expect(environment.names).toStrictEqual([name]);
      expect(environment.has(name)).toBe(true);
      expect(environment.lookup(name)).toBe(one);
      expect(Environment.EMPTY.has(name)).toBe(false);
    }
  });

  test.each`
    name             | text
    ${'a'}           | ${'a'}
    ${'_x1'}         | ${'_x1'}
    ${'op =='}       | ${'#ident("op ==")'}
    ${''}            | ${'#ident("")'}
    ${'const'}       | ${'#ident("const")'}
    ${'void'}        | ${'#ident("void")'}
    ${'true'}        | ${'#ident("true")'}
    ${'a@1'}         | ${'#ident("a@1")'}
    ${'x"y'}         | ${'#ident("x\\"y")'}
    ${'two\nlines'}  | ${'#ident("two\\nlines")'}
    ${'break k'}      | ${'breaker k'}
    ${'break return'} | ${'#ident("break return")'}
    ${'break if'}     | ${'#ident("break if")'}
    ${'escape'}       | ${'escape'}
    ${'escaper'}      | ${'escaper'}
    ${'breaker'}      | ${'#ident("breaker")'}
    ${'escape k'}     | ${'#ident("escape k")'}
  `('writes a reference to the variable $name as $text', ({ name, text }) => {
    const evaluate = () =>
      prepare(text)
        .evaluate(Environment.EMPTY);

    expect(VarRef.referenceTextOf(name)).toBe(text);
    expect(evaluate).toThrow(FlanRuntimeError);
    expect(evaluate)
      .toThrow(`Unbound variable: \`${VarRef.variableTextOf(name)}\`.`);
  });

  test.each`
    name              | text
    ${'a'}            | ${'a'}
    ${'escape'}       | ${'escape'}
    ${''}             | ${'""'}
    ${'a b'}          | ${'"a b"'}
    ${'x"y'}          | ${'"x\\"y"'}
    ${'two\nlines'}   | ${'"two\\nlines"'}
    ${'\u{d800}'}     | ${'"\\u{d800}"'}
    ${'if'}           | ${'"if"'}
    ${'break k'}      | ${'breaker k'}
    ${'break a b'}    | ${'breaker #ident("a b")'}
    ${'break if'}     | ${'breaker #ident("if")'}
    ${'break break'}  | ${'"break break"'}
    ${'break return'} | ${'"break return"'}
  `('a message shows the variable $name as $text', ({ name, text }) => {
    expect(VarRef.variableTextOf(name)).toBe(text);
  });

  test('throws an argument error for a name which is not a string, and a non-value', () => {
    for (const name of [7, null]) {
      // @ts-expect-error: a number for a name, on purpose
      expect(() => Environment.EMPTY.with(name, new FabricInt(1n)))
        .toThrow(FlanArgError);
      // @ts-expect-error: a number for a name, on purpose
      expect(() => Environment.EMPTY.has(name)).toThrow(FlanArgError);
      // @ts-expect-error: a number for a name, on purpose
      expect(() => Environment.EMPTY.lookup(name))
        .toThrow(FlanArgError);
    }
    for (const name of /** @type {Array<*>} */ ([7, null, undefined, ['a']])) {
      expect(() => VarRef.referenceTextOf(name))
        .toThrow(FlanArgError);
      expect(() => VarRef.variableTextOf(name))
        .toThrow(FlanArgError);
    }
    // @ts-expect-error: a bigint for a value, on purpose
    expect(() => Environment.EMPTY.with('a', 1n)).toThrow(FlanArgError);
    // @ts-expect-error: `null` for a value, on purpose
    expect(() => Environment.EMPTY.with('a', null))
      .toThrow(FlanArgError);
  });
});
