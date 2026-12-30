import { FlanArgError, FlanSyntaxError } from '@this/error';
import { ImportSources, SyntaxRecovery, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses a program, up to its first syntax error.
 *
 * @param {string} text The text.
 * @returns {*} The program.
 */
const parse = (text) =>
  FlanParser.parseProgram(text, 'p', { onProblem: () => null });

/**
 * Gets the messages of the syntax errors of a program after its first.
 *
 * @param {string} text The text.
 * @param {(text: string) => *} [parseLeft] What parses the text after that.
 * @returns {Array<string>} The messages.
 */
function laterOf(text, parseLeft = parse) {
  try {
    parse(text);
  } catch (e) {
    return SyntaxRecovery
      .laterErrorsOf(new Vat(ImportSources.CORE), text, /** @type {*} */ (e),
        parseLeft)
      .map((error) => error.message);
  }

  throw new Error('The text has no syntax error.');
}

describe('laterErrorsOf()', () => {
  test('gives those after the first, each where it is in the text', () => {
    expect(laterOf('a(1 1)\n\na(1)\n\na(2 2)\n\na(3)\n\na(\n  = 1)\n'))
      .toStrictEqual([
        'p:5:5: Unexpected token `2`; expected `,` or `)`.',
        'p:10:3: Unexpected token `=`; expected an expression.'
      ]);
  });

  test('gives none if there is one, or if the rest only follows from it', () => {
    expect(laterOf('a(1 1)\n\na(1)')).toStrictEqual([]);
    expect(laterOf('a(1 1)\n1 1')).toStrictEqual([]);
  });

  test('goes on past one which is not to be reported', () => {
    expect(laterOf('a(1 1)\n1 1\n\na(1)\n\na(1)\n\na(2 2)'))
      .toStrictEqual(['p:8:5: Unexpected token `2`; expected `,` or `)`.']);
  });

  test('parses only while there is an error', () => {
    /** @type {Array<string>} */
    const texts = [];

    laterOf('a(1 1)\n\na(1)\n\na(2 2)', (text) => {
      texts.push(text);
      return parse(text);
    });
    expect(texts).toStrictEqual(['\n\na(1)\n\na(2 2)', '\n\na(1)\n\n']);
  });

  test('stops where the engine runs out of stack, and at no other failure', () => {
    const text = 'a(1 1)\n\na(1)\n\na(2 2)';

    expect(laterOf(text, () => { throw new RangeError('Too deep.'); }))
      .toStrictEqual([]);
    expect(() => laterOf(text, () => { throw new TypeError('Oy.'); }))
      .toThrow('Oy.');
  });

  test('throws for arguments of the wrong classes', () => {
    const vat   = /** @type {*} */ (new Vat(ImportSources.CORE));
    const error = /** @type {*} */ (FlanSyntaxError.trailingComma(
      { line: 1, column: 1 }));

    expect(() => SyntaxRecovery.laterErrorsOf(error, '', error, parse))
      .toThrow(FlanArgError);
    expect(() => SyntaxRecovery.laterErrorsOf(vat, '', vat, parse))
      .toThrow(FlanArgError);
  });
});
