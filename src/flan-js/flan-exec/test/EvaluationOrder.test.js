import { Fval1Parser } from '@this/codec-fval1';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Environment } from '#p/Environment';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * An environment of {@link coreVat} which notes each name looked up in it,
 * as the evaluation of a compound literal looks its parts' variables up.
 */
class TracingEnvironment extends Environment {
  /** @type {Array<string>} The names looked up, in order. */
  #looked;

  /**
   * Constructs an instance.
   *
   * @param {object} bindings Map from name to the FVAL1 text of its value.
   * @param {Array<string>} looked Where to note the names looked up.
   */
  constructor(bindings, looked) {
    const values = new Map(Object.entries(bindings).map(
      ([name, text]) => [name, Fval1Parser.parseOne(text)]));

    super(values, coreVat.globalEnvironment.iotaFactory);
    this.#looked = looked;
  }

  /** @override */
  lookupElseNull(name) {
    this.#looked.push(name);
    return super.lookupElseNull(name);
  }
}

/**
 * Evaluates the text of an expression in an environment binding the given
 * names, and gets the names its evaluation looked up, in order.
 *
 * @param {string} text The text.
 * @param {object} bindings Map from name to the FVAL1 text of its value.
 * @returns {Array<string>} The names looked up.
 */
const lookupsOf = (text, bindings) => {
  /** @type {Array<string>} */
  const looked = [];

  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test'))
    .evaluate(new TracingEnvironment(bindings, looked));

  return looked;
};

describe('compound literals', () => {
  test('an array evaluates its items left to right, each once', () => {
    expect(lookupsOf('[...a, (b), hole * (c), ...a, (b)]',
      { a: '[1]', b: '2', c: '3' }))
      .toStrictEqual(['a', 'b', 'c', 'a', 'b']);
  });

  test('a record evaluates its parts left to right, each once', () => {
    // A pickle is a call of the intrinsics object's method, which looks up
    // no variable; its tag and payload are evaluated in order.
    expect(lookupsOf('{ (k): (y), b: [(x), hole * (z)], c: #(@T)((x)) }',
      { k: '"a"', x: '1', y: '2', z: '3' }))
      .toStrictEqual(['k', 'y', 'x', 'z', 'x']);
  });

  test('spreads are evaluated in order with parts, each once', () => {
    expect(lookupsOf('{ (z): [...x, (z), ...x], ...y, b: { ...y } }',
      { x: '[1]', y: '{}', z: '"a"' }))
      .toStrictEqual(['z', 'x', 'z', 'x', 'y', 'y']);
  });
});
