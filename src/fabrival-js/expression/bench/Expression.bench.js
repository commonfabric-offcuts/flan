/**
 * Benchmark cases for `Expression`, reading a document as a program: an
 * expression list, one expression per value, each ending with `;`, parsed
 * and then evaluated in the empty environment. `lang-literal-read` writes
 * each value as its literal, which is parsed once into the value (the fast
 * path: evaluating it does nothing more); `lang-construction-read` writes
 * each value as a construction, with every array element and record value
 * parenthesized at every depth, which is built anew by each evaluation.
 * `scripts/dev-bench` times them over its documents; see
 * `src/tester/bench/`.
 */

import { Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricRecord, FabricString, Hole
} from '@this/data-model';
import { Environment, Expression } from '@this/expression';

/**
 * Writes a value as compact FVAL1.
 *
 * @param {*} value The value.
 * @returns {string} The text.
 */
function compactOf(value) {
  return Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);
}

/**
 * Writes a value as a construction: an array or a record with each element
 * or property value written this way in parentheses; anything else as
 * compact FVAL1.
 *
 * @param {*} value The value.
 * @returns {string} The text.
 */
function constructionOf(value) {
  if (value instanceof FabricArray) {
    const elements = value.elements.map((e) =>
      (e === Hole.INSTANCE) ? 'void' : `(${constructionOf(e)})`);

    return `[${elements.join(',')}]`;
  } else if (value instanceof FabricRecord) {
    const properties = [];

    for (const key of value.sortedKeys) {
      const keyText = compactOf(new FabricString(key));

      properties.push(`${keyText}:(${constructionOf(value.getOrNull(key))})`);
    }

    return `{${properties.join(',')}}`;
  }

  return compactOf(value);
}

/**
 * Parses an expression list and evaluates each expression.
 *
 * @param {string} text The text.
 * @returns {number} How many expressions were evaluated.
 */
function readAll(text) {
  let count = 0;

  for (const expression of Expression.parseList(text)) {
    expression.evaluate(Environment.EMPTY);
    count++;
  }

  return count;
}

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   write: (value: *) => string, read: (text: string) => number }>} The
 *   cases: each a name, the writing function that makes the text to read,
 *   and the reading function.
 */
export const CASES = Object.freeze([
  {
    name:  'lang-literal-read',
    kind:  'read',
    write: (v) => `${compactOf(v)};`,
    read:  (text) => readAll(text)
  },
  {
    name:  'lang-construction-read',
    kind:  'read',
    write: (v) => `${constructionOf(v)};`,
    read:  (text) => readAll(text)
  }
].map((c) => Object.freeze(c)));
