import { FlanArgError, FlanSyntaxError } from '@this/error';
import { ImportSources, SyntaxRecovery, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { SYS_FLAN_SOURCES } from '#generated/sys-sources';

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

/**
 * The parts of messages by which the module `sys:syntaxRecovery` knows that an
 * error depends on the text around it, each with a text whose first error has
 * it.
 */
const CONTEXT_PHRASES = {
  ' outside ':                         'return 1',
  ' except at the top ':               'f()\nimport { x } from core:base',
  ' except to begin a method ':        'public f() => 1',
  ' except to begin a static member ': 'static fn f() => 1',
  ' in a program;':                    'export const x = 1',
  ' undeclared variable ':             'x = 1',
  ' namespace ':                       'import n from core:base\nn',
  ' a result guard ':                  'fn f() :: Int { 1 }',
  ' a variable\'s name ':              'const a = block b { const b = 1 }',
  ' return a value ':                  'fn f() :: void { return 1 }'
};

describe('the messages which depend on the text around the error', () => {
  /**
   * Gets the first syntax error of a program.
   *
   * @param {string} text The text.
   * @returns {string} The message, with no location.
   */
  function messageOf(text) {
    try {
      parse(text);
    } catch (e) {
      return /** @type {FlanSyntaxError} */ (e).catalogMessage;
    }

    throw new Error('The text has no syntax error.');
  }

  test('are known by the phrases which are listed here', () => {
    const [, list] = /** @type {Array<string>} */ (
      /^const CONTEXT_PHRASES = (\[[^]*?\n\])/m
        .exec(SYS_FLAN_SOURCES['syntaxRecovery']));

    expect(JSON.parse(list)).toStrictEqual(Object.keys(CONTEXT_PHRASES));
  });

  test.each(Object.entries(CONTEXT_PHRASES))('have %j', (phrase, text) => {
    expect(messageOf(text)).toMatch(/^Cannot /);
    expect(messageOf(text)).toContain(phrase);
  });

  test('begin `Unmatched` for a bracket', () => {
    expect(messageOf(')')).toMatch(/^Unmatched /);
  });

  test.each([...Object.values(CONTEXT_PHRASES), ')'])(
    'are not reported after another error: %j', (text) => {
      const alone = text.replace(/^import n.*\n/, '');

      expect(laterOf(`a(1 1)\n\na(1)\n\n${alone}\n\na(1)\n\na(2 2)`))
        .toHaveLength(1);
    });

  test('are not the ones at the end of the text with `Unterminated string`', () => {
    expect(messageOf('f("')).toMatch(/^Unterminated string/);
  });

  test.each([
    ['a, b',   ' expected an expression operator'],
    ['(a, b)', ' expected `'],
    ['a[b, c]', ' expected `']
  ])('have what could replace a comma which is in no list: %j', (text, phrase) => {
    expect(messageOf(text)).toMatch(/^Unexpected token `,`;/);
    expect(messageOf(text)).toContain(phrase);
  });

  test('have what could be there where a member of a class is to be', () => {
    expect(messageOf('class C { pubilc a() => 1 }'))
      .toContain('; expected a class member ');
  });
});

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
    expect(laterOf('a(1 1)\nreturn 1')).toStrictEqual([]);
  });

  test('gives each of a run of lines', () => {
    expect(laterOf('a b\nc d\ne f')).toStrictEqual([
      'p:2:3: Unexpected token `d`; expected an expression operator or end of statement.',
      'p:3:3: Unexpected token `f`; expected an expression operator or end of statement.'
    ]);
  });

  test('goes on past one which is not to be reported', () => {
    expect(laterOf('a(1 1)\nreturn 1\n\na(1)\n\na(1)\n\na(2 2)'))
      .toStrictEqual(['p:8:5: Unexpected token `2`; expected `,` or `)`.']);
  });

  test.each([
    ['which are all reported',       'a b\n'.repeat(200)],
    ['of which none is',             'return 1\n'.repeat(200)],
    ['where a part is the last',     `const a = [\n${'  1,\n'.repeat(200)}  1 1\n]\n`],
    ['where a bracket is missing',   `const a =\n${'  1,\n'.repeat(200)}  1\n]\n`]
  ])('parses no more than 20 times for many lines %s', (desc_unused, text) => {
    let count = 0;

    laterOf(`a b\n\n${text}`, (left) => {
      count++;
      return parse(left);
    });
    expect(count).toBeLessThanOrEqual(20);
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
