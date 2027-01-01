import { FlanArgError } from '@this/error';

import { Arg } from '#x/Arg';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Function as FunctionNode } from '#x/Function';
import { If } from '#x/If';
import { IgnoredResults } from '#x/IgnoredResults';
import { Import } from '#x/Import';
import { Loop } from '#x/Loop';
import { Program } from '#x/Program';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

// Small builders for hand-made trees.
const ref   = (/** @type {string} */ name) => VarRef.of(name);
/**
 * Makes a block.
 *
 * @param {Array<*>} statements The statements.
 * @param {*} [result] The result, or `null`.
 * @param {?string} [breaker] The breaker's name, or `null`.
 * @param {Array<*>} [vars] The variable definitions.
 * @returns {Block} The block.
 */
function block(statements, result = null, breaker = null, vars = []) {
  return Block.of(statements, result, null, breaker, vars);
}
const brk = (/** @type {string} */ breaker, /** @type {Array<*>} */ args) =>
  Call.of(ref(breaker), 'break', args);
const fn = (/** @type {*} */ expr, argDecls = [], name = null) =>
  FunctionNode.of(name, argDecls, expr);

/**
 * The `while` the parser makes: `block break { loop { block continue {
 * if (cond) body else break break } } }`.
 *
 * @param {*} body The loop's block.
 * @returns {Block} The `while`.
 */
const whileOf = (body) => block([
  Loop.of(block([If.of(ref('c'), body, brk('break break', []))], null,
    'break continue'))
], null, 'break break');

const find = (/** @type {FlanNode} */ node) => IgnoredResults.firstOf(node);

describe('firstOf()', () => {
  describe('finds nothing', () => {
    test.each`
      label                                        | node
      ${'a block whose result is used'}            | ${block([], ref('x'))}
      ${'an `if` as a block\'s result'}            | ${block([], If.of(ref('c'), block([], ref('a')), block([], ref('b'))))}
      ${'an `if` as a variable\'s value'}          | ${block([], ref('v'), null, [VarDef.of('v', If.of(ref('c'), block([], ref('a'))))])}
      ${'an `if` as an argument'}                  | ${block([Call.of(ref('f'), 'x', [If.of(ref('c'), block([], ref('a')))])])}
      ${'an `if` statement without results'}       | ${block([If.of(ref('c'), block([ref('a')]), block([ref('b')]))])}
      ${'a function\'s body\'s result'}            | ${block([fn(block([], ref('a')))])}
      ${'a `while` whose value is used'}           | ${block([], whileOf(block([brk('break break', [ref('v')])])))}
      ${'a `while` statement with bare breaks'}    | ${block([whileOf(block([brk('break break', []), brk('break continue', [])]))])}
      ${'a named block statement, valueless'}      | ${block([block([brk('break k', [])], null, 'break k')])}
      ${'a named block whose value is used'}       | ${block([], block([brk('break k', [ref('v')])], null, 'break k'))}
      ${'a `while` ending in a nested block'}      | ${block([whileOf(block([ref('a'), block([ref('v')], null, null, [VarDef.of('v', ref('a'))])]))])}
      ${'an `if` statement ending in one'}         | ${block([If.of(ref('c'), block([ref('a'), block([], null, null, [VarDef.of('v', ref('a'))])]))])}
      ${'a `Program` whose body is an `if`'}       | ${Program.of([], If.of(ref('c'), block([], ref('a'))))}
      ${'a top-level program\'s emitted `if`'}     | ${Program.of([], fn(block([Call.of(ref('emit result'), 'call', [If.of(ref('c'), block([], ref('a')))])])))}
    `('$label', ({ node }) => {
      expect(find(node)).toBeNull();
    });
  });

  describe('finds a `=>` result', () => {
    test('of an `if` statement, in its `then`', () => {
      const node = block([If.of(ref('c'), block([], ref('a')))]);

      expect(find(node)).toStrictEqual({
        kind: 'result', construct: 'if', name: null, lastInFunction: false,
        path: ['statements', 0, 'then', 'result'], span: null
      });
    });

    test('of an `if` statement, in only its `else`', () => {
      const node = block([
        If.of(ref('c'), block([ref('a')]), block([], ref('b')))
      ]);

      expect(find(node)?.path).toStrictEqual(
        ['statements', 0, 'else', 'result']);
    });

    test('of an `else if`', () => {
      const node = block([
        If.of(ref('c'), block([ref('a')]),
          If.of(ref('d'), block([], ref('b'))))
      ]);

      expect(find(node)).toMatchObject({
        construct: 'if', path: ['statements', 0, 'else', 'then', 'result']
      });
    });

    test('of a bare block statement', () => {
      const node = block([block([], ref('a'))]);

      expect(find(node)).toMatchObject(
        { kind: 'result', construct: 'block', name: null });
    });

    test('of a named block statement', () => {
      const node = block([block([], ref('a'), 'break k')]);

      expect(find(node)).toMatchObject(
        { kind: 'result', construct: 'namedBlock', name: 'k' });
    });

    test('of a `while`\'s block, though the `while`\'s value is used', () => {
      const node = block([], whileOf(block([], ref('a'))));

      expect(find(node)).toMatchObject({
        kind: 'result', construct: 'while',
        path: ['result', 'statements', 0, 'expr', 'statements', 0, 'then',
          'result']
      });
    });

    test('of a `Loop`\'s block alone, as a block', () => {
      expect(find(block([], Loop.of(block([], ref('a'))))))
        .toMatchObject({ construct: 'block', path: ['result', 'expr', 'result'] });
    });

    test('that is `void`, an empty block', () => {
      expect(find(block([If.of(ref('c'), block([], block([])))])))
        .toMatchObject({ construct: 'if' });
    });

    test('in an `if` which ends a function\'s body, with the hint', () => {
      const node = fn(block([If.of(ref('c'), block([], ref('a')))]));

      expect(find(node)).toMatchObject(
        { construct: 'if', lastInFunction: true });
    });

    test('in an `if` which ends a bare block ending a function\'s body, with the hint', () => {
      // `fn () { a; const v = a; if (c) { => v } }`, nested as the text is.
      const nested = block([If.of(ref('c'), block([], ref('v')))], null, null,
        [VarDef.of('v', ref('a'))]);
      const node   = fn(block([ref('a'), nested]));

      expect(find(node)).toMatchObject({
        construct: 'if', lastInFunction: true,
        path: ['expr', 'statements', 1, 'statements', 0, 'then', 'result']
      });
    });

    test('in an `if` which ends a named block ending a function\'s body, without it', () => {
      const named = block([If.of(ref('c'), block([], ref('v')))], null,
        'break k');
      const node  = fn(block([ref('a'), named]));

      expect(find(node)?.lastInFunction).toBe(false);
    });

    test('in an `if` before a function\'s last statement, without it', () => {
      const node = fn(block([If.of(ref('c'), block([], ref('a'))), ref('b')]));

      expect(find(node)?.lastInFunction).toBe(false);
    });

    test('in an `if` before a function\'s result, without it', () => {
      const node = fn(block([If.of(ref('c'), block([], ref('a')))], ref('b')));

      expect(find(node)?.lastInFunction).toBe(false);
    });

    test('at the innermost result, where the result is a block with one', () => {
      // `while (c) { a; const v = a; => v }`, nested as the text is.
      const nested = block([], ref('v'), null, [VarDef.of('v', ref('a'))]);
      const node   = block([If.of(ref('c'), block([ref('a')], nested))]);

      expect(find(node)).toMatchObject({
        construct: 'if', path: ['statements', 0, 'then', 'result', 'result']
      });
    });

    test('nested in a statement\'s block, not the outer one', () => {
      // `{ if (c) { => a } }` as the result: the `if` is a statement of the
      // used block.
      const node = block([], block([If.of(ref('c'), block([], ref('a')))]));

      expect(find(node)?.path).toStrictEqual(
        ['result', 'statements', 0, 'then', 'result']);
    });

    test('first in depth-first order', () => {
      const node = block([
        block([], ref('a')),
        If.of(ref('c'), block([], ref('b')))
      ]);

      expect(find(node)?.path).toStrictEqual(['statements', 0, 'result']);
    });

    test('with the span of the result, or else the nearest around it', () => {
      const withSpan = Block.of([If.of(ref('c'),
        Block.of([], VarRef.of('a', { start: 9, length: 1 })))]);
      const around   = Block.of([If.of(ref('c'),
        Block.of([], ref('a')), null, { start: 0, length: 12 })]);

      expect(find(withSpan)?.span).toStrictEqual({ start: 9, length: 1 });
      expect(find(around)?.span).toStrictEqual({ start: 0, length: 12 });
    });
  });

  describe('finds a `break` with a value', () => {
    test('out of a `while` statement', () => {
      const node = block([whileOf(block([brk('break break', [ref('v')])]))]);

      expect(find(node)).toMatchObject({
        kind: 'break', construct: 'while', name: null,
        path: ['statements', 0, 'statements', 0, 'expr', 'statements', 0,
          'then', 'statements', 0]
      });
    });

    test('out of a named block statement', () => {
      const node = block([block([brk('break k', [ref('v')])], null, 'break k')]);

      expect(find(node)).toMatchObject(
        { kind: 'break', construct: 'namedBlock', name: 'k' });
    });

    test('as a call whose message is made at run time, as `break k ?v` is', () => {
      const node = block([
        block([Call.applyOf(ref('break k'), 'break', ref('args'))], null,
          'break k')
      ]);

      expect(find(node)).toMatchObject({ kind: 'break', name: 'k' });
    });

    test('from inside a function within the block', () => {
      const node = block([
        whileOf(block([
          Call.of(ref('xs'), 'forEach', [fn(block([brk('break break',
            [ref('v')])]))])
        ]))
      ]);

      expect(find(node)).toMatchObject({ kind: 'break', construct: 'while' });
    });

    test('to the innermost block of the name', () => {
      // The inner `block k`'s value is used (it is an argument), so its
      // `break k v` is fine; the outer is a statement, but no break
      // refers to it.
      const node = block([
        block([Call.of(ref('f'), 'x',
          [block([brk('break k', [ref('v')])], null, 'break k')])], null,
        'break k')
      ]);

      expect(find(node)).toBeNull();
    });

    test('but not past a nearer declared argument of the name', () => {
      const node = block([
        block([fn(block([brk('break k', [ref('v')])]),
          [Arg.of('break k', 'required')])], null, 'break k')
      ]);

      expect(find(node)).toBeNull();
    });

    test('but not past a nearer variable of the name', () => {
      const node = block([
        block([
          block([brk('break k', [ref('v')])], null, null,
            [VarDef.of('break k', ref('x'))])
        ], null, 'break k')
      ]);

      expect(find(node)).toBeNull();
    });

    test('before the declaration of a variable of the name', () => {
      const early = brk('break k', [ref('v')]);
      const late  = brk('break k', [ref('v')]);
      const node  = block([
        block([], null, 'break k', [
          VarDef.of('a', early), VarDef.of('break k', ref('a')),
          VarDef.of('b', late)
        ])
      ]);

      expect(IgnoredResults.allOf(node)).toMatchObject(
        [{ kind: 'break', path: ['statements', 0, 'vars', 0, 'expr'] }]);
    });

    test('but not past a nearer import of the name', () => {
      const node = Program.of(
        [Import.of('core:base', [{ key: 'x', name: 'break k' }])],
        block([brk('break k', [ref('v')])]));

      expect(find(node)).toBeNull();
    });
  });

  test('throws for what is not a node', () => {
    // @ts-expect-error: a string for a node, on purpose
    expect(() => IgnoredResults.firstOf('x')).toThrow(FlanArgError);
  });
});

describe('messageOf()', () => {
  const base = {
    kind: 'result', name: null, lastInFunction: false, path: [], span: null
  };

  test.each`
    kind        | construct       | name    | last     | expected
    ${'result'} | ${'if'}         | ${null} | ${false} | ${'Cannot use a `=>` statement in an `if` whose value is not used.'}
    ${'result'} | ${'if'}         | ${null} | ${true}  | ${'Cannot use a `=>` statement in an `if` whose value is not used; to give the function\'s result, use `return`.'}
    ${'result'} | ${'block'}      | ${null} | ${false} | ${'Cannot use a `=>` statement in a block whose value is not used.'}
    ${'result'} | ${'namedBlock'} | ${'k'}  | ${false} | ${'Cannot use a `=>` statement in `block k`, whose value is not used.'}
    ${'result'} | ${'while'}      | ${null} | ${false} | ${'Cannot use a `=>` statement in the block of a `while`, whose value is never used.'}
    ${'break'}  | ${'while'}      | ${null} | ${false} | ${'Cannot `break` with a value out of a `while` whose value is not used.'}
    ${'break'}  | ${'namedBlock'} | ${'k'}  | ${false} | ${'Cannot `break k` with a value out of `block k`, whose value is not used.'}
    ${'break'}  | ${'block'}      | ${null} | ${false} | ${'Cannot break with a value out of a block whose value is not used.'}
  `('$kind in $construct ($last)', ({ kind, construct, name, last, expected }) => {
    expect(IgnoredResults.messageOf(/** @type {*} */ ({
      ...base, kind, construct, name, lastInFunction: last
    }))).toBe(expected);
  });
});
