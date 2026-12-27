import { FlanSyntaxError } from '@this/error';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses text, expecting a syntax error, and gives its message.
 *
 * @param {() => *} parse The parse.
 * @returns {string} The message.
 */
function errorOf(parse) {
  try {
    parse();
  } catch (e) {
    expect(e).toBeInstanceOf(FlanSyntaxError);
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Expected a syntax error.');
}

const program  = (/** @type {string} */ text) =>
  FlanParser.parseProgram(text, 'p');
const topLevel = (/** @type {string} */ text) =>
  FlanParser.parseTopLevelProgram(text, 'p');
const evalProg = (/** @type {string} */ text) =>
  FlanParser.parseEvalProgram(text, 'p');

describe('a stated result which goes nowhere is a syntax error', () => {
  test.each`
    label                                     | text                                                    | message
    ${'an `if` statement'}                    | ${'if (c) { => 1 } else { => 2 }\n=> 3'}               | ${'p:1:13: Cannot use a `=>` statement in an `if` whose value is not used.'}
    ${'an `if` with a result in one block'}   | ${'if (c) { f() } else { => 2 }\n=> 3'}                | ${'p:1:26: Cannot use a `=>` statement in an `if` whose value is not used.'}
    ${'an `else if`'}                         | ${'if (c) { f() } else if (d) { => 2 }\n=> 3'}         | ${'p:1:33: Cannot use a `=>` statement in an `if` whose value is not used.'}
    ${'a bare block statement'}               | ${'{ const a = 1; => a }\n=> 3'}                       | ${'p:1:19: Cannot use a `=>` statement in a block whose value is not used.'}
    ${'a named block statement'}              | ${'block k { => 1 }\n=> 3'}                            | ${'p:1:14: Cannot use a `=>` statement in `block k`, whose value is not used.'}
    ${'a `while`\'s block, used or not'}      | ${'const v = while (c) { => 1 }\n=> v'}                | ${'p:1:26: Cannot use a `=>` statement in the block of a `while`, whose value is never used.'}
    ${'`=> void`'}                            | ${'if (c) { => void }\n=> 3'}                          | ${'p:1:13: Cannot use a `=>` statement in an `if` whose value is not used.'}
    ${'a named `break` with a value'}         | ${'block k { break k 1 }\n=> 3'}                    | ${'p:1:11: Cannot `break k` with a value out of `block k`, whose value is not used.'}
    ${'a `while`\'s `break` with a value'}    | ${'while (c) { break 1 }\n=> 3'}                       | ${'p:1:13: Cannot `break` with a value out of a `while` whose value is not used.'}
    ${'a `break ?<operand>`'}                 | ${'while (c) { break ?x }\n=> 3'}                      | ${'p:1:13: Cannot `break` with a value out of a `while` whose value is not used.'}
    ${'a `break ?void`'}                      | ${'while (c) { break ?void }\n=> 3'}                   | ${'p:1:13: Cannot `break` with a value out of a `while` whose value is not used.'}
    ${'a `break k ?void`'}                    | ${'block k { break k ?void }\n=> 3'}                  | ${'p:1:11: Cannot `break k` with a value out of `block k`, whose value is not used.'}
    ${'a `break` from a function within'}     | ${'block k { xs.forEach(fn (i, v) { break k v }) }\n=> 3'} | ${'p:1:34: Cannot `break k` with a value out of `block k`, whose value is not used.'}
    ${'an inner `while`'}                     | ${'const v = while (c) { while (d) { break 1 }; break 2 }\n=> v'} | ${'p:1:35: Cannot `break` with a value out of a `while` whose value is not used.'}
    ${'an `if` ending a function\'s body'}    | ${'fn sign(n) {\n  if (n < 0) { => @neg } else { => @pos }\n}\n=> sign(1)'} | ${'p:2:19: Cannot use a `=>` statement in an `if` whose value is not used; to give the function\'s result, use `return`.'}
  `('$label', ({ text, message }) => {
    expect(errorOf(() => program(text))).toBe(message);
  });

  test('in a top-level program\'s inner statement', () => {
    expect(errorOf(() => topLevel('{ if (c) { => 1 }; 2 }'))).toBe(
      'p:1:15: Cannot use a `=>` statement in an `if` whose value is not used.');
  });

  test('in a lone expression, inside it', () => {
    expect(errorOf(() => FlanParser.parseExpression('{ { => 1 }; => 2 }')))
      .toBe('1:8: Cannot use a `=>` statement in a block whose value is not '
        + 'used.');
  });

  test('located past an astral character by code points', () => {
    expect(errorOf(() => program('const s = "\u{1F600}"; if (c) { => 1 }\n=> s')))
      .toBe('p:1:28: Cannot use a `=>` statement in an `if` whose value is not '
        + 'used.');
  });
});

describe('a stated result which is used is not an error', () => {
  test.each`
    label                                         | parse
    ${'an `if` as a variable\'s value'}           | ${() => program('const v = if (c) { => 1 } else { => 2 }\n=> v')}
    ${'an `if` as a block\'s result'}             | ${() => program('=> if (c) { => 1 } else { => 2 }')}
    ${'an `if` as an argument'}                   | ${() => program('f(if (c) { => 1 })\n=> 3')}
    ${'a named block as a result'}                | ${() => program('=> block k { break k 1 }')}
    ${'a `while` as a result'}                    | ${() => program('=> while (c) { break 1 }')}
    ${'a valueless `break` and `continue`'}       | ${() => program('while (c) { if (c) { continue }; break }\n=> 3')}
    ${'`break k`'}                                | ${() => program('block k { break k }\n=> 3')}
    ${'a `return` in an `if` statement'}          | ${() => program('fn f() { if (c) { return 1 }; return 2 }\n=> f()')}
    ${'a top-level program\'s statements'}        | ${() => topLevel('if (c) { => 1 }\nblock k { break k 2 }\nwhile (c) { break 3 }')}
    ${'a lone `--eval` expression'}               | ${() => evalProg('if (c) { => 1 } else { => 2 }')}
    ${'a lone `--eval` `while`'}                  | ${() => evalProg('while (c) { break 1 }')}
    ${'a lone expression'}                        | ${() => FlanParser.parseExpression('if (c) { => 1 }')}
  `('$label', ({ parse }) => {
    expect(parse).not.toThrow();
  });
});
