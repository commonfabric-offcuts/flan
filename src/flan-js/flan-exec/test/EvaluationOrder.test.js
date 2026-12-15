import { Fval1Parser } from '@this/codec-fval1';
import { FabricFunction } from '@this/data-model';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Evaluates the text of an expression in an environment binding each given
 * name to a zero-argument function that records its name and returns its
 * parsed FVAL1 value, and returns the recorded names in evaluation order.
 *
 * @param {string} text The text.
 * @param {object} bindings Map from name to the FVAL1 text of its value.
 * @returns {Array<string>} The names evaluated, in order.
 */
const orderOf = (text, bindings) => {
  /** @type {Array<string>} */
  const calls = [];
  let   env   = coreVat.globalEnvironment;

  for (const [name, valueText] of Object.entries(bindings)) {
    const value = Fval1Parser.parseOne(valueText);
    const fn    = new FabricFunction(coreVat.makeIota(), 0, () => {
      calls.push(name);
      return value;
    });

    env = env.with(name, fn);
  }

  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test'))
    .evaluate(env);

  return calls;
};

describe('compound literals', () => {
  test('an array evaluates its items left to right, each once', () => {
    expect(orderOf('[...a(), b(), hole * c(), ...a(), b()]',
      { a: '[1]', b: '2', c: '3' }))
      .toStrictEqual(['a', 'b', 'c', 'a', 'b']);
  });

  test('a record evaluates its parts left to right, each once', () => {
    // A pickle is a call of the intrinsics object's method; its tag and
    // payload are evaluated in order.
    expect(orderOf('{ (k()): y(), b: [x(), hole * z()], c: #(@T)(x()) }',
      { k: '"a"', x: '1', y: '2', z: '3' }))
      .toStrictEqual(['k', 'y', 'x', 'z', 'x']);
  });

  test('spreads are evaluated in order with parts, each once', () => {
    expect(orderOf('{ (z()): [...x(), z(), ...x()], ...y(), b: { ...y() } }',
      { x: '[1]', y: '{}', z: '"a"' }))
      .toStrictEqual(['z', 'x', 'z', 'x', 'y', 'y']);
  });
});
