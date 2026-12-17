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
    const span = { start: 3, length: 4 };
    const type = VarRef.of('Int');
    const a    = Arg.of('v', 'optKeyword',
      { key: 'k', type, doc: 'D.\n', unused: true, span });

    expect(a.kind).toBe('arg');
    expect(a.name).toBe('v');
    expect(a.argKind).toBe('optKeyword');
    expect(a.key).toBe('k');
    expect(a.type).toBe(type);
    expect(a.doc).toBe('D.\n');
    expect(a.unused).toBe(true);
    expect(a.span).toStrictEqual(span);
    expect(a.tag.string).toBe('core.flan.ast.Arg@1');
    expect(keysOf(a))
      .toEqual(['doc', 'key', 'kind', 'name', 'span', 'type', 'unused']);
  });

  test('has only what it is given', () => {
    const a = Arg.of('x', 'required');

    expect([a.key, a.type, a.doc, a.unused, a.span]).toStrictEqual(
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

    const typed = Arg.of(null, kind, { key, type: VarRef.of('Int') });

    expect(typed.type).toBeInstanceOf(VarRef);
    expect(keysOf(typed)).toEqual(
      (key === null) ? ['kind', 'type'] : ['key', 'kind', 'type']);
  });

  test.each`
    what                             | make
    ${'a name which is no string'}   | ${() => Arg.of(/** @type {*} */ (1), 'required')}
    ${'an unknown kind'}             | ${() => Arg.of('x', /** @type {*} */ ('maybe'))}
    ${'a keyword one with no key'}   | ${() => Arg.of('x', 'keyword')}
    ${'a positional one with a key'} | ${() => Arg.of('x', 'opt', { key: 'k' })}
    ${'a doc which is no string'}    | ${() => Arg.of('x', 'rest', { doc: /** @type {*} */ (1) })}
    ${'a type which is no VarRef'}   | ${() => Arg.of('x', 'required', { type: /** @type {*} */ (Literal.of(/** @type {*} */ (null))) })}
    ${'a documented placeholder'}    | ${() => Arg.of(null, 'required', { doc: 'D.\n' })}
    ${'an unused placeholder'}       | ${() => Arg.of(null, 'required', { unused: true })}
  `('rejects $what', ({ make }) => {
    expect(make).toThrow(FlanArgError);
  });

  test('survives `withoutSpans()`, losing its span and its type\'s span', () => {
    const a    = Arg.of('k', 'keyword', {
      key:  'k',
      type: VarRef.of('Int', { start: 4, length: 3 }),
      span: { start: 0, length: 7 }
    });
    const bare = /** @type {Arg} */ (FlanAst.withoutSpans(a));

    expect(bare).toBeInstanceOf(Arg);
    expect(bare.span).toBeNull();
    expect([bare.name, bare.argKind, bare.key])
      .toStrictEqual(['k', 'keyword', 'k']);
    expect(bare.type).toBeInstanceOf(VarRef);
    expect(/** @type {VarRef} */ (bare.type).name).toBe('Int');
    expect(/** @type {VarRef} */ (bare.type).span).toBeNull();
  });
});

describe('ClassVar', () => {
  test('holds a class\'s variable, and is its pickle', () => {
    const span = { start: 1, length: 9 };
    const v    = ClassVar.of('n', { opt: true, mutable: true, span });

    expect(v.kind).toBe('classVar');
    expect([v.name, v.type, v.opt, v.mutable, v.memberClass, v.unused, v.doc])
      .toStrictEqual(['n', null, true, true, false, false, null]);
    expect(v.span).toStrictEqual(span);
    expect(v.tag.string).toBe('core.flan.ast.ClassVar@1');
    expect(keysOf(v))
      .toEqual(['mutable', 'name', 'opt', 'span']);

    const t = VarRef.of('Int', { start: 11, length: 3 });
    const c = ClassVar.of('x', { type: t, opt: true, span });

    expect(c.type).toBe(t);
    expect(keysOf(c))
      .toEqual(['name', 'opt', 'span', 'type']);

    const m = ClassVar.of('y', { type: t, mutable: true, span });

    expect(m.type).toBe(t);
    expect(m.mutable).toBe(true);
    expect(keysOf(m))
      .toEqual(['mutable', 'name', 'span', 'type']);
  });

  test.each`
    what                                 | make
    ${'a name which is no string'}       | ${() => ClassVar.of(/** @type {*} */ (1))}
    ${'a member class which is opt'}     | ${() => ClassVar.of('I', { memberClass: true, opt: true })}
    ${'a member class which is let'}     | ${() => ClassVar.of('I', { memberClass: true, mutable: true })}
    ${'a type which is no VarRef'}       | ${() => ClassVar.of('x', { type: /** @type {*} */ ('Int') })}
    ${'a type on a member class'}        | ${() => ClassVar.of('I', { memberClass: true, type: VarRef.of('Int') })}
    ${'a doc which is no string'}        | ${() => ClassVar.of('x', { doc: /** @type {*} */ (1) })}
  `('rejects $what', ({ make }) => {
    expect(make).toThrow(FlanArgError);
  });

  test('survives `withoutSpans()`, losing its span and its type\'s span', () => {
    const v    = ClassVar.of('I', { memberClass: true, span: { start: 0 } });
    const bare = /** @type {ClassVar} */ (FlanAst.withoutSpans(v));

    expect(bare).toBeInstanceOf(ClassVar);
    expect(bare.span).toBeNull();
    expect(bare.memberClass).toBe(true);

    const typed = ClassVar.of('x', {
      type: VarRef.of('Int', { start: 10, length: 3 }),
      span: { start: 0, length: 13 }
    });
    const bareTyped = /** @type {ClassVar} */ (FlanAst.withoutSpans(typed));

    expect(bareTyped.span).toBeNull();
    expect(bareTyped.type).toBeInstanceOf(VarRef);
    expect(/** @type {VarRef} */ (bareTyped.type).name).toBe('Int');
    expect(/** @type {VarRef} */ (bareTyped.type).span).toBeNull();
  });
});
