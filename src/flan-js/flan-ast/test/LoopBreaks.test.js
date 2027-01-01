import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FlanArgError, FlanAstError } from '@this/error';
import { FlanAst } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Function as FunctionNode } from '#x/Function';
import { LoopBreaks } from '#x/LoopBreaks';
import { VarDef } from '#x/VarDef';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';

// Small builders for hand-made trees.
const breakOf = (/** @type {VarId} */ id) =>
  Call.of(VarRef.of(id), 'break', []);
const fn = (/** @type {*} */ body) => FunctionNode.of(null, [], body);
const loopBlock = (/** @type {VarId} */ breaker, /** @type {*} */ body) =>
  Block.of([body], null, null, breaker);
const declaring = (/** @type {string} */ name, /** @type {*} */ body) =>
  Block.of([body], null, null, null, [VarDef.of(name, VarRef.of('x'))]);

describe('LoopBreaks.firstOf()', () => {
  test('finds a function which refers to what `break` ends outside itself', () => {
    const call = breakOf(VarId.BREAK);
    const tree = loopBlock(VarId.BREAK, fn(call));

    expect(LoopBreaks.firstOf(tree)).toStrictEqual({
      word: 'break', inFunction: true, blockName: null, node: call.target,
      path: ['statements', 0, 'expr', 'target'], span: null
    });
  });

  test('finds one which refers to what `continue` ends', () => {
    const tree = loopBlock(VarId.CONTINUE, fn(breakOf(VarId.CONTINUE)));

    expect(LoopBreaks.firstOf(tree)?.word).toBe('continue');
  });

  test('finds a reference with no loop around it at all', () => {
    const call = breakOf(VarId.BREAK);

    expect(LoopBreaks.firstOf(call)).toStrictEqual({
      word: 'break', inFunction: false, blockName: null, node: call.target,
      path: ['target'], span: null
    });
    const node = VarRef.of(VarId.CONTINUE);

    expect(LoopBreaks.firstOf(fn(node)))
      .toStrictEqual({
        word: 'continue', inFunction: false, blockName: null, node,
        path: ['expr'], span: null
      });
  });

  test('finds one through two functions, with a loop outside both', () => {
    const tree = loopBlock(VarId.BREAK, fn(fn(breakOf(VarId.BREAK))));

    expect(LoopBreaks.firstOf(tree)?.inFunction).toBe(true);
  });

  test('finds the first in the text\'s order', () => {
    const tree = Block.of([
      loopBlock(VarId.BREAK, fn(breakOf(VarId.BREAK))),
      breakOf(VarId.CONTINUE)
    ], null, null, null);

    expect(LoopBreaks.firstOf(tree)?.word).toBe('break');
  });

  test('names a `block` around a `break` whose value is its name', () => {
    const tree = loopBlock(VarId.ofBreaker('k'),
      Call.of(VarRef.of(VarId.BREAK), 'break', [VarRef.of('k')]));

    expect(LoopBreaks.firstOf(tree)?.blockName).toBe('k');
  });

  test('finds none where a loop in the function binds the breaker', () => {
    const tree = fn(loopBlock(VarId.BREAK, breakOf(VarId.BREAK)));

    expect(LoopBreaks.firstOf(tree)).toBeNull();
  });

  test('tells which of a loop\'s breakers is outside of the function', () => {
    const tree = loopBlock(VarId.BREAK, fn(breakOf(VarId.CONTINUE)));

    expect(LoopBreaks.firstOf(tree))
      .toMatchObject({ word: 'continue', inFunction: false });
  });

  test('names no `block` where the name is a variable\'s', () => {
    const call = Call.of(VarRef.of(VarId.BREAK), 'break', [VarRef.of('k')]);

    expect(LoopBreaks.firstOf(declaring('k', call))?.blockName)
      .toBeNull();
  });

  test('finds none for a named block\'s breaker', () => {
    const tree = loopBlock(VarId.ofBreaker('out'), fn(breakOf(VarId.ofBreaker('out'))));

    expect(LoopBreaks.firstOf(tree)).toBeNull();
  });

  test('finds none outside any function, within a loop', () => {
    expect(LoopBreaks.firstOf(loopBlock(VarId.BREAK, breakOf(VarId.BREAK))))
      .toBeNull();
  });

  test('finds each one just once, called or not, in and out of a function',
    () => {
      const [outer, inner, value] = [VarId.BREAK, VarId.CONTINUE,
        VarId.BREAK].map((id) => VarRef.of(id));
      const func  = FunctionNode.of(null, [], Call.of(inner, 'break', []));
      const tree  = Block.of([Call.of(outer, 'break', []), func], value);

      expect(LoopBreaks.allOf(tree).map(({ node, word }) => [node, word]))
        .toStrictEqual([
          [outer, 'break'], [inner, 'continue'], [value, 'break']
        ]);
      expect(LoopBreaks.allOf(Block.of([], null))).toStrictEqual([]);
    });

  test('words the messages as the parser does', () => {
    const at = { node: VarRef.of(VarId.BREAK), path: [], span: null };

    expect(LoopBreaks.messageOf(
      { word: 'continue', inFunction: true, blockName: null, ...at }))
      .toBe('Cannot use `continue` here: no loop encloses it in this function.');
    expect(LoopBreaks.messageOf(
      { word: 'break', inFunction: false, blockName: null, ...at }))
      .toBe('Cannot use `break` outside a loop.');
    expect(LoopBreaks.messageOf(
      { word: 'break', inFunction: false, blockName: 'k', ...at }))
      .toBe('Cannot use `break` outside a loop; to break the block `k`, '
        + 'write `break k <value>` or `break k`.');
  });

  test('throws for a non-node', () => {
    expect(() => LoopBreaks.firstOf(/** @type {*} */ ('x')))
      .toThrow(FlanArgError);
  });
});

describe('reading an AST from data', () => {
  // Programs' ASTs, with a named `break`'s reference to its block's breaker
  // made one to a loop's, as the parser would never make it.
  const misread = (/** @type {string} */ text) => FlanAst.programFromValue(
    Fval1Parser.parseOne(
      Fval1Stringifier.stringify(FlanParser.parseProgram(text)).replace(
        /( id: #core\.flan\.ast\.VarId@1 \{)\s*name: @out,\s*role: @breaker/g,
        '$1 role: @break')));

  test('throws for an unnamed `break` reaching a loop out of a function', () => {
    const text =
      'block out { while (true) { (fn () { break out })() } }\n=> 1';

    expect(() => misread(text)).toThrow(FlanAstError);
    expect(() => misread(text))
      .toThrow('Cannot use `break` here: no loop encloses it in this function.');
  });

  test('throws for an unnamed `break` with no loop around it', () => {
    expect(() => misread('block out { break out }\n=> 1'))
      .toThrow('Cannot use `break` outside a loop.');
  });

  test('accepts a named `break` out of a function', () => {
    const program = FlanParser.parseProgram(
      'block out { while (true) { (fn () { break out })() } }\n=> 1');
    const data    = Fval1Parser.parseOne(Fval1Stringifier.stringify(program));

    expect(() => FlanAst.programFromValue(data)).not.toThrow();
  });
});
