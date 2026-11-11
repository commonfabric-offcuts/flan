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
 *
 * One call case, `lang-identifier-parse`, parses (without evaluating) a
 * program that is mostly identifiers: variables, getter steps, and method
 * steps, with names of a few lengths, up to the longest an identifier may
 * be. It reports nanoseconds per program parsed.
 */

import { Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricRecord, FabricString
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
    const elements = [];
    const items    = value.items();

    while (items.next()) {
      const count = items.holeCount;

      if (count === 0) {
        elements.push(`(${constructionOf(items.element)})`);
      } else {
        elements.push((count === 1) ? 'void' : `void*${count}`);
      }
    }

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
 * Writes an identifier-dense program: an expression list of 100
 * expressions, each a variable followed by getter and method steps, every
 * name taken in turn from the given ones.
 *
 * @param {ReadonlyArray<string>} names The names, each an identifier.
 * @returns {string} The program.
 */
function identifierProgramOf(names) {
  const expressions = [];
  let   at          = 0;
  const next        = () => names[at++ % names.length];

  for (let i = 0; i < 100; i++) {
    expressions.push(`${next()}.${next()}.${next()}(1).${next()}`
      + `.${next()}("a", 2).${next()};`);
  }

  return expressions.join('\n');
}

/**
 * Makes `count` names of the given length, each an identifier.
 *
 * @param {number} count How many.
 * @param {number} length The length of each.
 * @returns {ReadonlyArray<string>} The names.
 */
function namesOf(count, length) {
  return Object.freeze(Array.from({ length: count }, (_unused, i) =>
    `${String.fromCharCode(97 + i)}${'propertyName1'.repeat(8)}`
      .slice(0, length)));
}

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs
 *   `lang-identifier-parse` parses, each with its name for the report: names
 *   of one or two characters, of typical lengths, and of exactly the longest
 *   an identifier may be (100 characters).
 */
const IDENTIFIER_PROGRAMS = Object.freeze([
  {
    name:  'short',
    input: identifierProgramOf(['a', 'b', 'x', 'y', 'id', 'n', 'v'])
  },
  {
    name:  'typical',
    input: identifierProgramOf(['value', 'firstName', 'elements', 'length',
      'toString', 'propertyName', 'items', 'type', 'getOrNull'])
  },
  {
    name:  'long100',
    input: identifierProgramOf(namesOf(7, 100))
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   write?: (value: *) => string, read?: (text: string) => number,
 *   inputs?: ReadonlyArray<{ name: string, input: string }>,
 *   callsPerRun?: number,
 *   run?: (text: string, count: number) => number }>} The cases: each a
 *   name, and for a reading case, the writing function that makes the text
 *   to read and the reading function; for the call case, the programs and
 *   the function that parses one of them the given number of times and sums
 *   the expression counts.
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
  },
  {
    name:        'lang-identifier-parse',
    kind:        'call',
    callsPerRun: 10,
    inputs:      IDENTIFIER_PROGRAMS,
    run:         (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += Expression.parseList(text).length;
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
