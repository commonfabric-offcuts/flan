import { BaseValueParser } from '@this/fval-syntax';

import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Class } from '#x/Class';
import { Function as FunctionNode } from '#x/Function';
import { If } from '#x/If';
import { Import } from '#x/Import';
import { Intrinsics } from '#x/Intrinsics';
import { Loop } from '#x/Loop';
import { ModuleExport } from '#x/ModuleExport';
import { Program } from '#x/Program';
import { Project } from '#x/Project';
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
  Project.KEYWORD, Import.KEYWORD, Program.EXPORT_KEYWORD, ModuleExport.KEYWORD,
  VarDef.UNUSED_KEYWORD,
  VarDef.KEYWORD, VarDef.LET_KEYWORD,
  If.KEYWORD, If.ELSE_KEYWORD,
  Block.KEYWORD, Block.BREAKER_KEYWORD,
  Loop.WHILE_KEYWORD, Loop.BREAK_KEYWORD, Loop.CONTINUE_KEYWORD,
  FunctionNode.KEYWORD, FunctionNode.RETURN_KEYWORD,
  Try.KEYWORD, Try.CATCH_KEYWORD, Try.FINALLY_KEYWORD, Throw.KEYWORD,
  Call.NEW_KEYWORD,
  Class.KEYWORD, Class.FINAL_KEYWORD, Class.PUBLIC_KEYWORD,
  Class.STATIC_KEYWORD, Class.THIS_KEYWORD, Class.EXTENDS_KEYWORD,
  Class.SUPER_KEYWORD,
  ...Intrinsics.WORD_OPERATORS
];

describe('ReservedWords', () => {
  test('is exactly the implementation\'s keywords, each once', () => {
    expect([...ReservedWords.WORDS].sort()).toStrictEqual([...KEYWORDS].sort());
    expect(new Set(ReservedWords.WORDS).size).toBe(ReservedWords.WORDS.length);
  });

  test('`has()` is `true` for each word, and not for others', () => {
    for (const word of ReservedWords.WORDS) {
      expect(ReservedWords.has(word)).toBe(true);
    }

    for (const word of ['it', 'x', 'from', 'constructor', 'emit']) {
      expect(ReservedWords.has(word)).toBe(false);
    }
  });

  test('has as its reference words those of the names a class\'s code binds', () => {
    expect([...ReservedWords.REFERENCE_WORDS]).toStrictEqual([
      [Class.THIS_NAME, Class.THIS_KEYWORD], [Class.CLASS_NAME, Class.KEYWORD]
    ]);
  });

  test.each(ReservedWords.WORDS)(
    'a reference to the variable `%s` is written as a program writes it',
    (word) => {
      expect(VarRef.referenceTextOf(word)).toBe(`#ident("${word}")`);
      expect(VarRef.referenceTextOf(`break ${word}`))
        .toBe(`#ident("break ${word}")`);
    });

  test.each(ReservedWords.WORDS)(
    'a message shows the variable `%s` as a string literal', (word) => {
      expect(VarRef.variableTextOf(word)).toBe(`"${word}"`);
    });

  test.each([...ReservedWords.REFERENCE_WORDS])(
    'a reference to `%s` is written `%s`', (name, word) => {
      expect(VarRef.referenceTextOf(name)).toBe(word);
      expect(VarRef.variableTextOf(name)).toBe(word);
    });
});
