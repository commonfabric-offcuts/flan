import {
  Block, Call, Class, Function as FunctionNode, If, Import, Intrinsics, Loop,
  Program, Throw, Try, VarDef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { BaseValueParser } from '@this/fval-syntax';

import { ReservedWords } from '#x/ReservedWords';

/**
 * @type {Array<string>} Every word some part of the implementation treats as
 * a keyword: the value syntax's reserved words, the AST classes' keyword
 * constants, and the operator words. The reserved-word list must be exactly
 * these.
 */
const KEYWORDS = [
  ...BaseValueParser.RESERVED_WORDS,
  Import.KEYWORD, Program.EXPORT_KEYWORD, VarDef.UNUSED_KEYWORD,
  VarDef.KEYWORD, VarDef.LET_KEYWORD,
  If.KEYWORD, If.ELSE_KEYWORD,
  Block.KEYWORD, Block.BREAKER_KEYWORD,
  Loop.WHILE_KEYWORD, Loop.BREAK_KEYWORD, Loop.CONTINUE_KEYWORD,
  FunctionNode.KEYWORD, FunctionNode.RETURN_KEYWORD,
  Try.KEYWORD, Try.CATCH_KEYWORD, Try.FINALLY_KEYWORD, Throw.KEYWORD,
  Call.NEW_KEYWORD,
  Class.KEYWORD, Class.FINAL_KEYWORD, Class.PUBLIC_KEYWORD,
  Class.STATIC_KEYWORD, Class.THIS_NAME, Class.EXTENDS_KEYWORD,
  Class.SUPER_NAME,
  ...Intrinsics.WORD_OPERATORS
];

describe('ReservedWords', () => {
  test('is exactly the implementation\'s keywords, each once', () => {
    expect([...ReservedWords.WORDS].sort()).toStrictEqual([...KEYWORDS].sort());
    expect(new Set(ReservedWords.WORDS).size).toBe(ReservedWords.WORDS.length);
  });

  test('`has()` answers for each word, and not for others', () => {
    for (const word of ReservedWords.WORDS) {
      expect(ReservedWords.has(word)).toBe(true);
    }

    for (const word of ['it', 'x', 'from', 'constructor', 'emit']) {
      expect(ReservedWords.has(word)).toBe(false);
    }
  });

  test.each(ReservedWords.WORDS)('the parser refuses `%s` as a name', (word) => {
    expect(() => FlanParser.parseExpression(`fn (${word}) => 1`)).toThrow();
  });

  test.each(ReservedWords.WORDS)(
    'the parser reports no declaration where `%s` refers to a name',
    (word) => {
      const texts = [
        `[${word}]`, `(${word})`, `1 + ${word}`, `{ :${word} }`, `f(:${word})`,
        `breaker ${word}`, `block #ident("${word}") { break ${word} }`
      ];

      for (const text of texts) {
        let message = '';

        try {
          FlanParser.parseExpression(text);
        } catch (e) {
          message = /** @type {Error} */ (e).message;
        }

        expect(message).not.toContain('Cannot declare');
      }
    });

  test.each`
    text                                 | message
    ${'[unused]'}                        | ${'1:2: Cannot use `unused` as a name: it is a reserved word.'}
    ${'(unused)'}                        | ${'1:2: Cannot use `unused` as a name: it is a reserved word.'}
    ${'1 + unused'}                      | ${'1:5: Cannot use `unused` as a name: it is a reserved word.'}
    ${'1 + export'}                      | ${'1:5: Cannot use `export` as a name: it is a reserved word.'}
    ${'{ :if }'}                         | ${'1:4: Cannot use `if` as a name: it is a reserved word.'}
    ${'f(:if)'}                          | ${'1:4: Cannot use `if` as a name: it is a reserved word.'}
    ${'breaker if'}                      | ${'1:9: Cannot use `if` as a name: it is a reserved word.'}
    ${'block #ident("if") { break if }'} | ${'1:28: Cannot use `if` as a name: it is a reserved word.'}
  `('reports $message for $text', ({ text, message }) => {
    expect(() => FlanParser.parseExpression(text)).toThrow(message);
  });
});
