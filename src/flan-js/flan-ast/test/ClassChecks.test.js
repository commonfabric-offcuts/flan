import { FabricInt } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { Block } from '#x/Block';
import { Class } from '#x/Class';
import { ClassChecks } from '#x/ClassChecks';
import { Function as FunctionNode } from '#x/Function';
import { If } from '#x/If';
import { Literal } from '#x/Literal';
import { Loop } from '#x/Loop';
import { Throw } from '#x/Throw';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';

// Small builders for hand-made trees.
const ref   = (/** @type {string} */ name) => VarRef.of(name);
const lit   = (/** @type {number} */ v) =>
  Literal.of(new FabricInt(BigInt(v)));
const set   = (/** @type {string} */ name, /** @type {*} */ expr) =>
  VarSet.of(name, expr);
const block = (/** @type {Array<*>} */ statements, /** @type {*} */ result
  = null) => Block.of(statements, result);
const param = (/** @type {string} */ name, kind = 'required') =>
  ({ name, kind });
const ctor  = (/** @type {Array<*>} */ params, /** @type {*} */ body) =>
  FunctionNode.of(null, params, body);
const named = (/** @type {string} */ name, /** @type {*} */ body) =>
  FunctionNode.of(name, [], body);
const cls   = (/** @type {Array<*>} */ vars, /** @type {*} */ construct,
    methods = [], funcs = []) =>
  Class.of('C', vars, construct, methods, funcs);

/**
 * Gets the message of the first problem in a tree.
 *
 * @param {*} root The tree.
 * @returns {?string} The message, or `null` for none.
 */
const messageOf = (/** @type {*} */ root) =>
  ClassChecks.firstOf(root)?.message ?? null;

describe('ClassChecks.firstOf()', () => {
  test('needs a node', () => {
    expect(() => ClassChecks.firstOf(/** @type {*} */ (1)))
      .toThrow(FlanArgError);
  });

  test('passes a class whose constructor assigns on every path', () => {
    const body = block([If.of(ref('a'),
      block([set('x', lit(1))]), block([set('x', lit(2))]))]);

    expect(messageOf(cls([{ name: 'x' }], ctor([param('a')], body))))
      .toBeNull();
  });

  test('passes a parameter which is an instance variable', () => {
    expect(messageOf(cls([{ name: 'x' }], ctor([param('x')], block([])))))
      .toBeNull();
  });

  test('passes a throwing path which assigns nothing', () => {
    const body = block([
      If.of(ref('a'), block([Throw.of(lit(1))]),
        block([set('x', lit(1))]))
    ]);

    expect(messageOf(cls([{ name: 'x' }], ctor([param('a')], body))))
      .toBeNull();
  });

  test.each([
    ['a path not assigning',
      cls([{ name: 'x' }], ctor([param('a')],
        block([If.of(ref('a'), block([set('x', lit(1))]), null)]))),
      /not assigned on every path/],
    ['no constructor', cls([{ name: 'x' }], null), /no constructor assigns/],
    ['two assignments',
      cls([{ name: 'x' }], ctor([], block([set('x', lit(1)),
        set('x', lit(2))]))), /twice/],
    ['an assignment in a loop',
      cls([{ name: 'x' }], ctor([], block([Loop.of(block([set('x', lit(1))]))]))),
      /here: a constructor assigns/],
    ['`this` too early',
      cls([{ name: 'x' }], ctor([], block([ref('this'), set('x', lit(1))]))),
      /`this` before/],
    ['a read too early',
      cls([{ name: 'x' }, { name: 'y' }], ctor([],
        block([set('y', ref('x')), set('x', lit(1))]))), /`x` before/],
    ['an initializer using `this`',
      cls([{ name: 'x', expr: ref('this') }], null), /`this` in an instance/],
    ['an initializer using a later variable',
      cls([{ name: 'y', expr: ref('x') }, { name: 'x', expr: lit(1) }], null),
      /before it has a value/],
    ['a method assigning',
      cls([{ name: 'x', expr: lit(1) }], null,
        [named('m', block([set('x', lit(2))]))]), /outside the constructor/],
    ['a method named like an instance variable',
      cls([{ name: 'x', expr: lit(1) }], null, [named('x', lit(1))]),
      /like an instance variable/],
    ['a universal method\'s name',
      cls([], null, [named('iota', lit(1))]), /every object has/],
    ['an optional parameter for a required variable',
      cls([{ name: 'x' }], ctor([param('x', 'opt')], block([]))),
      /`const \?x`/],
    ['a parameter for an initialized variable',
      cls([{ name: 'x', expr: lit(1) }], ctor([param('x')], block([]))),
      /with an initializer/]
  ])('finds %s', (label_unused, root, message) => {
    expect(messageOf(root)).toMatch(message);
  });

  test('gives the path to the problem', () => {
    const root  = Block.of([], null, null, null, [], [
      cls([{ name: 'x', expr: lit(1) }], null,
        [named('m', block([set('x', lit(2))]))])
    ]);
    const found = ClassChecks.firstOf(root);

    expect(found?.path)
      .toStrictEqual(['funcs', 0, 'methods', 0, 'expr', 'statements', 0]);
  });
});
