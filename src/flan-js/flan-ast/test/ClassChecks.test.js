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

  // A method with parameters, for the getter and operator rules.
  const method = (/** @type {string} */ name, /** @type {Array<*>} */ params) =>
    FunctionNode.of(name, params, lit(1));

  test.each([
    ['a getter', method('get size', [])],
    ['a binary operator\'s method', method('op *', [param('k')])],
    ['an optional-parameter binary operator\'s method',
      method('op *', [param('k', 'opt')])],
    ['`op +` as a prefix operator', method('op +', [])],
    ['`op -` as a binary operator', method('op -', [param('o')])],
    ['`op ~`', method('op ~', [])],
    ['`op !`', method('op !', [])],
    ['`op as`', method('op as', [param('c')])],
    ['`op []` with two parameters', method('op []', [param('a'), param('b')])],
    ['`op ()` with a rest parameter', method('op ()', [param('r', 'rest')])],
    ['a name which is no identifier', method('a b', [])]
  ])('passes %s', (label_unused, m) => {
    expect(messageOf(cls([], null, [m]))).toBeNull();
  });

  test.each([
    ['a getter with a parameter', method('get size', [param('z')]),
      'Cannot define getter `"get size"` with parameters: a getter call '
        + 'passes none.'],
    ['a class\'s own `op new`', method('op new', []),
      'Cannot define method `"op new"`: it is a class\'s own method, not an '
        + 'object\'s.'],
    ['a class\'s own `op as from`', method('op as from', [param('v')]),
      'Cannot define method `"op as from"`: it is a class\'s own method, not '
        + 'an object\'s.'],
    ['a class\'s own `op instanceof from`',
      method('op instanceof from', [param('v')]),
      'Cannot define method `"op instanceof from"`: it is a class\'s own '
        + 'method, not an object\'s.'],
    ['an `op` name no operator calls', method('op !=', [param('o')]),
      'Cannot define method `"op !="`: no operator a class may define for '
        + 'its objects calls it.'],
    ['a universal getter\'s full name', method('get class', []),
      'Cannot define method `"get class"`: every object has a method of '
        + 'that name.'],
    ['a universal comparison', method('op ==', [param('o')]),
      'Cannot define method `"op =="`: every object has a method of that '
        + 'name.'],
    ['a binary operator with none', method('op *', []),
      'Cannot define method `"op *"` with these parameters: its operator '
        + 'passes 1 argument, positionally.'],
    ['a binary operator with a keyword',
      method('op *', [{ name: 'k', kind: 'keyword', key: 'k' }]),
      'Cannot define method `"op *"` with these parameters: its operator '
        + 'passes 1 argument, positionally.'],
    ['`op ~` with one', method('op ~', [param('a')]),
      'Cannot define method `"op ~"` with these parameters: its operator '
        + 'passes none.'],
    ['`op !` with one', method('op !', [param('a')]),
      'Cannot define method `"op !"` with these parameters: its operator '
        + 'passes none.'],
    ['`op +` with two', method('op +', [param('a'), param('b')]),
      'Cannot define method `"op +"` with these parameters: its operator '
        + 'passes none or 1 argument, positionally.']
  ])('finds %s', (label_unused, m, message) => {
    expect(messageOf(cls([], null, [m]))).toBe(message);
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
