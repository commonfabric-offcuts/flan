import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FlanArgError, FlanAstError } from '@this/error';
import { FlanAst } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Function as FunctionNode } from '#x/Function';
import { LoopBreaks } from '#x/LoopBreaks';
import { VarRef } from '#x/VarRef';

// Small builders for hand-made trees.
const breakOf = (/** @type {string} */ name) =>
  Call.of(VarRef.of(name), 'break', []);
const fn = (/** @type {*} */ body) => FunctionNode.of(null, [], body);
const loopBlock = (/** @type {string} */ breaker, /** @type {*} */ body) =>
  Block.of([body], null, null, breaker);

describe('LoopBreaks.firstOf()', () => {
  test('finds a function which refers to `break break` outside itself', () => {
    const tree = loopBlock('break break', fn(breakOf('break break')));

    expect(LoopBreaks.firstOf(tree)).toStrictEqual(
      { word: 'break', path: ['statements', 0], span: null });
  });

  test('finds one which refers to `break continue`', () => {
    const tree = loopBlock('break continue', fn(breakOf('break continue')));

    expect(LoopBreaks.firstOf(tree)?.word).toBe('continue');
  });

  test('finds none where a loop in the function binds the breaker', () => {
    const tree = fn(loopBlock('break break', breakOf('break break')));

    expect(LoopBreaks.firstOf(tree)).toBeNull();
  });

  test('finds none for a named block\'s breaker', () => {
    const tree = loopBlock('break out', fn(breakOf('break out')));

    expect(LoopBreaks.firstOf(tree)).toBeNull();
  });

  test('finds none outside any function', () => {
    expect(LoopBreaks.firstOf(loopBlock('break break', breakOf('break break'))))
      .toBeNull();
  });

  test('words the message as the parser does', () => {
    expect(LoopBreaks.messageOf({ word: 'continue', path: [], span: null }))
      .toBe('Cannot use `continue` here: no loop encloses it in this function.');
  });

  test('refuses a non-node', () => {
    expect(() => LoopBreaks.firstOf(/** @type {*} */ ('x')))
      .toThrow(FlanArgError);
  });
});

describe('reading an AST from data', () => {
  test('refuses an unnamed `break` reaching a loop out of a function', () => {
    // The parser lets `#ident("break break")` through (deliberate misuse);
    // the AST reader holds data to the rule text is held to.
    const program = FlanParser.parseProgram(
      'while (true) { (fn () { #ident("break break").break() })() }\n=> 1');
    const data    = Fval1Parser.parseOne(Fval1Stringifier.stringify(program));

    expect(() => FlanAst.programFromValue(data)).toThrow(FlanAstError);
    expect(() => FlanAst.programFromValue(data))
      .toThrow('Cannot use `break` here: no loop encloses it in this function.');
  });

  test('accepts a named `break` out of a function', () => {
    const program = FlanParser.parseProgram(
      'block out { while (true) { (fn () { break out => void })() } }\n=> 1');
    const data    = Fval1Parser.parseOne(Fval1Stringifier.stringify(program));

    expect(() => FlanAst.programFromValue(data)).not.toThrow();
  });
});
