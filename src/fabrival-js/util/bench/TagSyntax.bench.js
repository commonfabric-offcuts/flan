/**
 * Benchmark cases for `TagSyntax`: each predicate, called on its own over a
 * set of representative texts (identifiers of several lengths, versioned and
 * hierarchical tags, a text past a component's length limit, and two texts
 * outside the syntax), reported in nanoseconds per call. `scripts/dev-bench`
 * runs them; see `src/tester/bench/`.
 */

import { TagSyntax } from '@this/util';

/** @type {string} An identifier longer than any component may be. */
const LONG_IDENTIFIER = 'propertyName'.repeat(22);

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The texts each
 *   predicate is timed on, each with its name for the report.
 */
const INPUTS = Object.freeze([
  { name: 'a',                   input: 'a' },
  { name: 'someKey',             input: 'someKey' },
  { name: 'Tag@1',               input: 'Tag@1' },
  { name: 'com.example.Thing@2', input: 'com.example.Thing@2' },
  { name: 'a.b.c.d@123',         input: 'a.b.c.d@123' },
  { name: 'ident12',             input: LONG_IDENTIFIER.slice(0, 12) },
  { name: 'ident16',             input: LONG_IDENTIFIER.slice(0, 16) },
  { name: 'ident24',             input: LONG_IDENTIFIER.slice(0, 24) },
  { name: 'ident40',             input: LONG_IDENTIFIER.slice(0, 40) },
  { name: 'ident257',            input: LONG_IDENTIFIER.slice(0, 257) },
  { name: 'a.b',                 input: 'a.b' },
  { name: 'x@0',                 input: 'x@0' }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   inputs: ReadonlyArray<{ name: string, input: string }>,
 *   run: (text: string, count: number) => number }>} The cases: each a name,
 *   the texts, and the function that calls the predicate on one of them the
 *   given number of times and counts the `true` answers. Each case's loop is
 *   written out, rather than made by a shared helper, so that each predicate
 *   is called from a call site of its own.
 */
export const CASES = Object.freeze([
  {
    name:   'tag-syntax-isUnquotedKey',
    kind:   'call',
    inputs: INPUTS,
    run:    (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        if (TagSyntax.isUnquotedKey(text)) {
          result++;
        }
      }
      return result;
    }
  },
  {
    name:   'tag-syntax-isUnquoted',
    kind:   'call',
    inputs: INPUTS,
    run:    (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        if (TagSyntax.isUnquoted(text)) {
          result++;
        }
      }
      return result;
    }
  },
  {
    name:   'tag-syntax-isTag',
    kind:   'call',
    inputs: INPUTS,
    run:    (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        if (TagSyntax.isTag(text)) {
          result++;
        }
      }
      return result;
    }
  },
  {
    name:   'tag-syntax-isTypeTag',
    kind:   'call',
    inputs: INPUTS,
    run:    (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        if (TagSyntax.isTypeTag(text)) {
          result++;
        }
      }
      return result;
    }
  },
  {
    name:   'tag-syntax-unquotedFlaw',
    kind:   'call',
    inputs: INPUTS,
    run:    (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        if ((TagSyntax.unquotedFlaw(text) === null)) {
          result++;
        }
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
