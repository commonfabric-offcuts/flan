import { Fval1Parser } from '@this/codec-fval1';
import { FabricFunction } from '@this/data-model';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { ExecFrame } from '#p/ExecFrame';
import { Translator } from '#p/Translator';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** The translator, for evaluating expressions directly against a frame. */
const translator = new Translator(ImportSources.CORE);

/**
 * Evaluates the text of an expression in an environment binding each given
 * name to a zero-argument function that records its name and returns its
 * parsed FVAL1 value, and returns the recorded names in evaluation order.
 *
 * @param {string} text The text.
 * @param {object} bindings Map from name to the FVAL1 text of its value.
 * @returns {Array<string>} The names evaluated, in order.
 */
const callOrderOf = (text, bindings) => {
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

/**
 * Translates and evaluates the text of an expression against an `ExecFrame`
 * whose `captures` array is wrapped in a `Proxy` that records each variable
 * slot read, returning the external names read in order.
 *
 * @param {string} text The text.
 * @param {object} bindings Map from name to the FVAL1 text of its value.
 * @returns {Array<string>} The variable names read, in order.
 */
const varReadsOf = (text, bindings) => {
  const { exec, frameSize, externalIds } = translator.translateExpression(
    FlanParser.parseExpression(text, 'test'));
  // Each is the name of a variable, as the text has no breaker but its own.
  const names       = /** @type {ReadonlyArray<string>} */ (externalIds);
  const rawCaptures = names.map((name) =>
    Fval1Parser.parseOne(/** @type {*} */ (bindings)[name]));
  /** @type {Array<string>} */
  const reads = [];
  const tracedCaptures = new Proxy(rawCaptures, {
    get(target, prop, receiver) {
      if (typeof prop === 'string') {
        const index = Number(prop);

        if (Number.isInteger(index) && (index >= 0)
            && (index < names.length)) {
          reads.push(names[index]);
        }
      }

      return Reflect.get(target, prop, receiver);
    }
  });
  const locals = (frameSize === 0)
    ? /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY))
    : new Array(frameSize);
  const frame = new ExecFrame(
    locals, tracedCaptures, coreVat.globalEnvironment.iotaFactory);

  exec.evaluateElseNull(frame);

  return reads;
};

describe('compound literals', () => {
  describe('variable references', () => {
    test('an array evaluates its items left to right, each once', () => {
      expect(varReadsOf('[...a, (b), hole * (c), ...a, (b)]',
        { a: '[1]', b: '2', c: '3' }))
        .toStrictEqual(['a', 'b', 'c', 'a', 'b']);
    });

    test('a record evaluates its parts left to right, each once', () => {
      // A pickle is a call of the intrinsics object's method, which reads no
      // variable; its tag and payload are evaluated in order.
      expect(varReadsOf('{ (k): (y), b: [(x), hole * (z)], c: #(@T)((x)) }',
        { k: '"a"', x: '1', y: '2', z: '3' }))
        .toStrictEqual(['k', 'y', 'x', 'z', 'x']);
    });

    test('spreads are evaluated in order with parts, each once', () => {
      expect(varReadsOf('{ (z): [...x, (z), ...x], ...y, b: { ...y } }',
        { x: '[1]', y: '{}', z: '"a"' }))
        .toStrictEqual(['z', 'x', 'z', 'x', 'y', 'y']);
    });
  });

  describe('function calls', () => {
    test('an array evaluates its items left to right, each once', () => {
      expect(callOrderOf('[...a(), b(), hole * c(), ...a(), b()]',
        { a: '[1]', b: '2', c: '3' }))
        .toStrictEqual(['a', 'b', 'c', 'a', 'b']);
    });

    test('a record evaluates its parts left to right, each once', () => {
      expect(callOrderOf('{ (k()): y(), b: [x(), hole * z()], c: #(@T)(x()) }',
        { k: '"a"', x: '1', y: '2', z: '3' }))
        .toStrictEqual(['k', 'y', 'x', 'z', 'x']);
    });

    test('spreads are evaluated in order with parts, each once', () => {
      expect(callOrderOf('{ (z()): [...x(), z(), ...x()], ...y(), b: { ...y() } }',
        { x: '[1]', y: '{}', z: '"a"' }))
        .toStrictEqual(['z', 'x', 'z', 'x', 'y', 'y']);
    });
  });
});
