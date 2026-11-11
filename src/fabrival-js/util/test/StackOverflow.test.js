import { FabrivalRuntimeError, FabrivalSyntaxError } from '@this/error';
import { StackOverflow } from '@this/util';

/** @type {object} A location of nowhere, for a syntax error. */
const NOWHERE = Object.freeze({ line: null, column: null });

/**
 * Makes the engine's own stack overflow, by recursing until it throws.
 *
 * @returns {Error} The error.
 */
function realOverflow() {
  const dive = () => dive() + 1;

  try {
    dive();
  } catch (e) {
    return /** @type {Error} */ (e);
  }

  throw new Error('No overflow.');
}

/**
 * Makes the error the engine throws for a regular expression it has too
 * little of the stack to compile, if it has one: compiles a fresh one at each
 * frame on the way back up from an overflow, until one compiles.
 *
 * @returns {?Error} The error, or `null` if the engine throws none.
 */
function realRegExpOverflow() {
  let result = null;
  let done   = false;
  let count  = 0;

  const dive = () => {
    try {
      dive();
    } catch (e) {
      if (!done) {
        try {
          new RegExp(`q(?:a|b${count++})*z`).test('qabz');
          done = true;
        } catch (e2) {
          if (!(e2 instanceof RangeError)) {
            result = e2;
            done   = true;
          }
        }
      }
      throw e;
    }
  };

  try {
    dive();
  } catch {
    // Expected.
  }

  return result;
}

describe('StackOverflow', () => {
  describe('.isOverflow()', () => {
    test('recognizes the engine\'s stack overflow', () => {
      expect(StackOverflow.isOverflow(realOverflow())).toBe(true);
    });

    test('recognizes the engine\'s failure to compile a regular expression for want of stack, if it has one', () => {
      const error = realRegExpOverflow();

      if (error !== null) {
        expect(StackOverflow.isOverflow(error)).toBe(true);
      }
    });

    test.each`
    what                                  | error
    ${'an engine refusal of a string'}    | ${new RangeError('Invalid string length')}
    ${'another `RangeError`'}             | ${new RangeError('Maximum call stack size exceeded, or so it says')}
    ${'a `TypeError`'}                    | ${new TypeError('Not that.')}
    ${'a `SyntaxError` of another kind'}  | ${new SyntaxError('Cannot convert x to a BigInt')}
    ${'a project runtime error'}          | ${new FabrivalRuntimeError('Maximum call stack size exceeded')}
    ${'a project syntax error'}           | ${new FabrivalSyntaxError('Maximum call stack size exceeded', NOWHERE)}
    ${'a non-error'}                      | ${'Maximum call stack size exceeded'}
    ${'`null`'}                           | ${null}
    `('does not take $what for one', ({ error }) => {
      expect(StackOverflow.isOverflow(error)).toBe(false);
    });
  });

  describe('.translate()', () => {
    const outOfStack = () => new FabrivalRuntimeError('Out of stack.');

    test('makes the error for the engine\'s stack overflow', () => {
      expect(StackOverflow.translate(realOverflow(), outOfStack))
        .toStrictEqual(new FabrivalRuntimeError('Out of stack.'));
    });

    test('makes the error for an overflow caught from deep inside a recursion', () => {
      const dive = () => dive() + 1;
      let   result = null;

      try {
        dive();
      } catch (e) {
        result = StackOverflow.translate(e, outOfStack);
      }

      expect(result).toStrictEqual(new FabrivalRuntimeError('Out of stack.'));
    });

    test.each`
    what                 | error
    ${'a `RangeError`'}  | ${new RangeError('Invalid string length')}
    ${'a project error'} | ${new FabrivalSyntaxError('Nope.', NOWHERE)}
    ${'a `TypeError`'}   | ${new TypeError('Not that.')}
    ${'a non-error'}     | ${'boom'}
    `('gives back $what as it is', ({ error }) => {
      expect(StackOverflow.translate(error, outOfStack)).toBe(error);
    });
  });
});
