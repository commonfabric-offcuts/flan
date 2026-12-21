import { BaseValueParser } from '@this/fval-syntax';

import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Class } from '#x/Class';
import { Function as FunctionNode } from '#x/Function';
import { If } from '#x/If';
import { Import } from '#x/Import';
import { Intrinsics } from '#x/Intrinsics';
import { Loop } from '#x/Loop';
import { Program } from '#x/Program';
import { ReservedWords } from '#x/ReservedWords';
import { Throw } from '#x/Throw';
import { Try } from '#x/Try';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';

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

  test('has as its reference words those a class\'s code binds', () => {
    expect([...ReservedWords.REFERENCE_WORDS].sort()).toStrictEqual(
      [Class.THIS_NAME, Class.SUPER_NAME, Class.KEYWORD].sort());
  });

  test.each(ReservedWords.WORDS)(
    'a reference to the variable `%s` is written as a program writes it',
    (word) => {
      const isReference = ReservedWords.REFERENCE_WORDS.includes(word);

      expect(VarRef.referenceTextOf(word))
        .toBe(isReference ? word : `#ident("${word}")`);
      expect(VarRef.referenceTextOf(`break ${word}`))
        .toBe(`#ident("break ${word}")`);
    });
});
