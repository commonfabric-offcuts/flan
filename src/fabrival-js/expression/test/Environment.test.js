import { Fval1Parser } from '@this/codec-fval1';
import { FabricInteger } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';
import { Environment } from '@this/expression';

describe('Environment', () => {
  test('`EMPTY` binds nothing', () => {
    expect(Environment.EMPTY.names).toStrictEqual([]);
    expect(Environment.EMPTY.has('value')).toBe(false);
    expect(() => Environment.EMPTY.lookup('value'))
      .toThrow(FabrivalRuntimeError);
    expect(() => Environment.EMPTY.lookup('value'))
      .toThrow('Unbound variable: `value`.');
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
    expect(() => a.lookup('b')).toThrow('Unbound variable: `b`.');
  });

  test('`with()` of a bound name replaces the binding', () => {
    const env = Environment.EMPTY
      .with('a', new FabricInteger(1n))
      .with('a', new FabricInteger(2n));

    expect(env.names).toStrictEqual(['a']);
    expect(env.lookup('a').value).toBe(2n);
  });

  test('`names` is sorted and frozen', () => {
    const env = Environment.EMPTY
      .with('zed', new FabricInteger(1n))
      .with('alpha', new FabricInteger(2n));

    expect(env.names).toStrictEqual(['alpha', 'zed']);
    expect(Object.isFrozen(env.names)).toBe(true);
  });

  test('instances are frozen', () => {
    expect(Object.isFrozen(Environment.EMPTY)).toBe(true);
    expect(Object.isFrozen(Environment.EMPTY.with('a', new FabricInteger(1n))))
      .toBe(true);
  });

  test('throws an argument error for a name which is not an identifier, and a non-value', () => {
    for (const name of ['', 'a_b', '1a', 'Tag@1', 'a-b', 7, null]) {
      expect(() => Environment.EMPTY.with(name, new FabricInteger(1n)))
        .toThrow(FabrivalArgumentError);
      expect(() => Environment.EMPTY.has(name)).toThrow(FabrivalArgumentError);
      expect(() => Environment.EMPTY.lookup(name))
        .toThrow(FabrivalArgumentError);
    }
    expect(() => Environment.EMPTY.with('a', 1n)).toThrow(FabrivalArgumentError);
    expect(() => Environment.EMPTY.with('a', null))
      .toThrow(FabrivalArgumentError);
  });
});
