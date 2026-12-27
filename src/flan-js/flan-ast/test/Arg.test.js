import { FlanArgError } from '@this/error';

import { Arg } from '#x/Arg';
import { ClassVar } from '#x/ClassVar';
import { FlanAst } from '#x/FlanAst';
import { Literal } from '#x/Literal';
import { VarRef } from '#x/VarRef';

/**
 * Gets the keys of a node's payload.
 *
 * @param {*} node The node.
 * @returns {Array<string>} The keys.
 */
const keysOf = (node) => [...node.payload.keys()];

describe('Arg', () => {
  test('holds an argument declaration, and is its pickle', () => {
    const span  = { start: 3, length: 4 };
    const guard = VarRef.of('Int');
    const a     = Arg.of('v', 'optKeyword',
      { key: 'k', guard, doc: 'D.\n', unused: true, span });

    expect(a.kind).toBe('arg');
    expect(a.name).toBe('v');
    expect(a.argKind).toBe('optKeyword');
    expect(a.key).toBe('k');
    expect(a.guard).toBe(guard);
    expect(a.doc).toBe('D.\n');
    expect(a.unused).toBe(true);
    expect(a.span).toStrictEqual(span);
    expect(a.tag.string).toBe('core.flan.ast.Arg@1');
    expect(keysOf(a))
      .toEqual(['doc', 'guard', 'key', 'kind', 'name', 'span', 'unused']);
  });

  test('has only what it is given', () => {
    const a = Arg.of('x', 'required');

    expect([a.key, a.guard, a.doc, a.unused, a.span]).toStrictEqual(
      [null, null, null, false, null]);
    expect(keysOf(a))
      .toEqual(['kind', 'name']);
  });

  test.each`
    kind             | key
    ${'required'}    | ${null}
    ${'opt'}         | ${null}
    ${'rest'}        | ${null}
    ${'keyword'}     | ${'k'}
    ${'optKeyword'}  | ${'k'}
    ${'keywordRest'} | ${null}
  `('is a placeholder, with no name, of kind $kind', ({ kind, key }) => {
    const a = Arg.of(null, kind, { key });

    expect([a.name, a.argKind, a.key]).toStrictEqual([null, kind, key]);
    expect(keysOf(a)).toEqual((key === null) ? ['kind'] : ['key', 'kind']);

    const guarded = Arg.of(null, kind, { key, guard: VarRef.of('Int') });

    expect(guarded.guard).toBeInstanceOf(VarRef);
    expect(keysOf(guarded)).toEqual(
      (key === null) ? ['guard', 'kind'] : ['guard', 'key', 'kind']);
  });

  test.each`
    what                             | make
    ${'a name which is no string'}   | ${() => Arg.of(/** @type {*} */ (1), 'required')}
    ${'an unknown kind'}             | ${() => Arg.of('x', /** @type {*} */ ('maybe'))}
    ${'a keyword one with no key'}   | ${() => Arg.of('x', 'keyword')}
    ${'a positional one with a key'} | ${() => Arg.of('x', 'opt', { key: 'k' })}
    ${'a doc which is no string'}    | ${() => Arg.of('x', 'rest', { doc: /** @type {*} */ (1) })}
    ${'a guard which is no VarRef'}  | ${() => Arg.of('x', 'required', { guard: /** @type {*} */ (Literal.of(/** @type {*} */ (null))) })}
    ${'a documented placeholder'}    | ${() => Arg.of(null, 'required', { doc: 'D.\n' })}
    ${'an unused placeholder'}       | ${() => Arg.of(null, 'required', { unused: true })}
  `('throws for $what', ({ make }) => {
    expect(make).toThrow(FlanArgError);
  });

  test('survives `withoutSpans()`, losing its span and its guard\'s span', () => {
    const a    = Arg.of('k', 'keyword', {
      key:   'k',
      guard: VarRef.of('Int', { start: 4, length: 3 }),
      span:  { start: 0, length: 7 }
    });
    const bare = /** @type {Arg} */ (FlanAst.withoutSpans(a));

    expect(bare).toBeInstanceOf(Arg);
    expect(bare.span).toBeNull();
    expect([bare.name, bare.argKind, bare.key])
      .toStrictEqual(['k', 'keyword', 'k']);
    expect(bare.guard).toBeInstanceOf(VarRef);
    expect(/** @type {VarRef} */ (bare.guard).name).toBe('Int');
    expect(/** @type {VarRef} */ (bare.guard).span).toBeNull();
  });
});

describe('ClassVar', () => {
  test('holds a class\'s variable, and is its pickle', () => {
    const span = { start: 1, length: 9 };
    const v    = ClassVar.of('n', { opt: true, mutable: true, span });

    expect(v.kind).toBe('classVar');
    expect([v.name, v.guard, v.opt, v.mutable, v.memberClass, v.unused, v.doc])
      .toStrictEqual(['n', null, true, true, false, false, null]);
    expect(v.span).toStrictEqual(span);
    expect(v.tag.string).toBe('core.flan.ast.ClassVar@1');
    expect(keysOf(v))
      .toEqual(['mutable', 'name', 'opt', 'span']);

    const g = VarRef.of('Int', { start: 11, length: 3 });
    const c = ClassVar.of('x', { guard: g, opt: true, span });

    expect(c.guard).toBe(g);
    expect(keysOf(c))
      .toEqual(['guard', 'name', 'opt', 'span']);

    const m = ClassVar.of('y', { guard: g, mutable: true, span });

    expect(m.guard).toBe(g);
    expect(m.mutable).toBe(true);
    expect(keysOf(m))
      .toEqual(['guard', 'mutable', 'name', 'span']);
  });

  test.each`
    what                                 | make
    ${'a name which is no string'}       | ${() => ClassVar.of(/** @type {*} */ (1))}
    ${'a member class which is opt'}     | ${() => ClassVar.of('I', { memberClass: true, opt: true })}
    ${'a member class which is let'}     | ${() => ClassVar.of('I', { memberClass: true, mutable: true })}
    ${'a guard which is no VarRef'}      | ${() => ClassVar.of('x', { guard: /** @type {*} */ ('Int') })}
    ${'a guard on a member class'}       | ${() => ClassVar.of('I', { memberClass: true, guard: VarRef.of('Int') })}
    ${'a doc which is no string'}        | ${() => ClassVar.of('x', { doc: /** @type {*} */ (1) })}
  `('throws for $what', ({ make }) => {
    expect(make).toThrow(FlanArgError);
  });

  test('survives `withoutSpans()`, losing its span and its guard\'s span', () => {
    const v    = ClassVar.of('I', { memberClass: true, span: { start: 0 } });
    const bare = /** @type {ClassVar} */ (FlanAst.withoutSpans(v));

    expect(bare).toBeInstanceOf(ClassVar);
    expect(bare.span).toBeNull();
    expect(bare.memberClass).toBe(true);

    const guarded = ClassVar.of('x', {
      guard: VarRef.of('Int', { start: 10, length: 3 }),
      span:  { start: 0, length: 13 }
    });
    const bareGuarded = /** @type {ClassVar} */ (FlanAst.withoutSpans(guarded));

    expect(bareGuarded.span).toBeNull();
    expect(bareGuarded.guard).toBeInstanceOf(VarRef);
    expect(/** @type {VarRef} */ (bareGuarded.guard).name).toBe('Int');
    expect(/** @type {VarRef} */ (bareGuarded.guard).span).toBeNull();
  });
});
