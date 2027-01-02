import { FabricArray, FabricInt } from '@this/data-model';

import { Block } from '#x/Block';
import { Class } from '#x/Class';
import { ClassRefs } from '#x/ClassRefs';
import { ClassVar } from '#x/ClassVar';
import { Function as FunctionNode } from '#x/Function';
import { Literal } from '#x/Literal';
import { StaticRef } from '#x/StaticRef';
import { SuperConstruct } from '#x/SuperConstruct';
import { VarDef } from '#x/VarDef';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';

// Small builders for hand-made trees.
const ref   = (/** @type {import('#x/VarId').Id} */ id) => VarRef.of(id);
const one   = () => Literal.of(new FabricInt(1n));
const named = (/** @type {string} */ name, /** @type {*} */ body) =>
  FunctionNode.methodOf(name, [], body);

/**
 * Makes a class with one static variable, `v`, and the given methods.
 *
 * @param {string} name The class's name.
 * @param {Array<*>} methods Its methods.
 * @param {Array<*>} staticMethods Its static methods.
 * @returns {Class} The class.
 */
const classOf = (name, methods, staticMethods) => Class.of(name, [],
  FunctionNode.of(null, [], Block.of([
    SuperConstruct.of(Literal.of(new FabricArray([])))])),
  methods, [], null, false, null,
  {
    staticVars:        [ClassVar.of('v')],
    staticConstructor: FunctionNode.of(null, [],
      Block.of([VarSet.of('v', one())])),
    staticMethods
  },
  ref('Object'));

describe('ClassRefs.staticRefsOf()', () => {
  test('gives where each reference to the class is', () => {
    const own      = StaticRef.of(ref('K'), 'v');
    const objects  = StaticRef.of(ref(VarId.CLASS), 'v');
    const nested   = StaticRef.of(ref('K'), 'v');
    const inner    = classOf('J', [named('g', nested)], []);
    const holder   = Block.of([], Literal.of(new FabricInt(2n)), null, null,
      [], [inner]);
    const node     = classOf('K', [named('t', objects)],
      [named('s', own), named('m', holder)]);
    const refs     = ClassRefs.staticRefsOf(node);

    expect(refs.get(own)).toBe('static');
    expect(refs.get(objects)).toBe('instance');
    expect(refs.get(nested)).toBe('nested');
    expect(refs.size).toBe(3);
  });

  test('finds a reference before a variable of the class\'s name is declared', () => {
    const before = StaticRef.of(ref('K'), 'v');
    const own    = StaticRef.of(ref('K'), 'v');
    const after  = StaticRef.of(ref('K'), 'v');
    const body   = Block.of([], after, null, null, [
      VarDef.of('a', before), VarDef.of('K', own), VarDef.of('b', after)
    ]);
    const refs   = ClassRefs.staticRefsOf(classOf('K', [], [named('m', body)]));

    expect(refs.get(before)).toBe('static');
    expect(refs.get(own)).toBe('static');
    expect(refs.has(after)).toBe(false);
  });

  test('leaves a same-named class inside it its own references', () => {
    const innerRef = StaticRef.of(ref('K'), 'v');
    const inner    = classOf('K', [], [named('get', innerRef)]);
    const holder   = Block.of([], Literal.of(new FabricInt(2n)), null, null,
      [], [inner]);
    const outerRef = StaticRef.of(ref('K'), 'v');
    const node     = classOf('K', [], [named('get', outerRef),
      named('inner', holder)]);

    expect(ClassRefs.staticRefsOf(node).get(outerRef)).toBe('static');
    expect(ClassRefs.staticRefsOf(node).has(innerRef)).toBe(false);
    expect(ClassRefs.staticRefsOf(inner).get(innerRef)).toBe('static');
  });
});
