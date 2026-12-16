import { FlanArgError } from '@this/error';

import { ClassVar } from '#x/ClassVar';
import { FlanAst } from '#x/FlanAst';
import { Literal } from '#x/Literal';
import { Param } from '#x/Param';
import { VarRef } from '#x/VarRef';

/**
 * Gets the keys of a node's payload.
 *
 * @param {*} node The node.
 * @returns {Array<string>} The keys.
 */
const keysOf = (node) => [...node.payload.keys()];

describe('Param', () => {
  test('holds a parameter, and is its pickle', () => {
    const span = { start: 3, length: 4 };
    const type = VarRef.of('Int');
    const p    = Param.of('v', 'optKeyword',
      { key: 'k', type, doc: 'D.\n', unused: true, span });

    expect(p.kind).toBe('param');
    expect(p.name).toBe('v');
    expect(p.paramKind).toBe('optKeyword');
    expect(p.key).toBe('k');
    expect(p.type).toBe(type);
    expect(p.doc).toBe('D.\n');
    expect(p.unused).toBe(true);
    expect(p.span).toStrictEqual(span);
    expect(p.tag.string).toBe('core.flan.ast.Param@1');
    expect(keysOf(p))
      .toEqual(['doc', 'key', 'kind', 'name', 'span', 'type', 'unused']);
  });

  test('has only what it is given', () => {
    const p = Param.of('x', 'required');

    expect([p.key, p.type, p.doc, p.unused, p.span]).toStrictEqual(
      [null, null, null, false, null]);
    expect(keysOf(p))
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
    const p = Param.of(null, kind, { key });

    expect([p.name, p.paramKind, p.key]).toStrictEqual([null, kind, key]);
    expect(keysOf(p)).toEqual((key === null) ? ['kind'] : ['key', 'kind']);

    const typed = Param.of(null, kind, { key, type: VarRef.of('Int') });

    expect(typed.type).toBeInstanceOf(VarRef);
    expect(keysOf(typed)).toEqual(
      (key === null) ? ['kind', 'type'] : ['key', 'kind', 'type']);
  });

  test.each`
    what                             | make
    ${'a name which is no string'}   | ${() => Param.of(/** @type {*} */ (1), 'required')}
    ${'an unknown kind'}             | ${() => Param.of('x', /** @type {*} */ ('maybe'))}
    ${'a keyword one with no key'}   | ${() => Param.of('x', 'keyword')}
    ${'a positional one with a key'} | ${() => Param.of('x', 'opt', { key: 'k' })}
    ${'a doc which is no string'}    | ${() => Param.of('x', 'rest', { doc: /** @type {*} */ (1) })}
    ${'a type which is no VarRef'}   | ${() => Param.of('x', 'required', { type: /** @type {*} */ (Literal.of(/** @type {*} */ (null))) })}
    ${'a documented placeholder'}    | ${() => Param.of(null, 'required', { doc: 'D.\n' })}
    ${'an unused placeholder'}       | ${() => Param.of(null, 'required', { unused: true })}
  `('rejects $what', ({ make }) => {
    expect(make).toThrow(FlanArgError);
  });

  test('survives `withoutSpans()`, losing its span and its type\'s span', () => {
    const p    = Param.of('k', 'keyword', {
      key:  'k',
      type: VarRef.of('Int', { start: 4, length: 3 }),
      span: { start: 0, length: 7 }
    });
    const bare = /** @type {Param} */ (FlanAst.withoutSpans(p));

    expect(bare).toBeInstanceOf(Param);
    expect(bare.span).toBeNull();
    expect([bare.name, bare.paramKind, bare.key])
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
    expect([v.name, v.opt, v.mutable, v.memberClass, v.unused, v.doc])
      .toStrictEqual(['n', true, true, false, false, null]);
    expect(v.span).toStrictEqual(span);
    expect(v.tag.string).toBe('core.flan.ast.ClassVar@1');
    expect(keysOf(v))
      .toEqual(['mutable', 'name', 'opt', 'span']);
  });

  test.each`
    what                             | make
    ${'a name which is no string'}   | ${() => ClassVar.of(/** @type {*} */ (1))}
    ${'a member class which is opt'} | ${() => ClassVar.of('I', { memberClass: true, opt: true })}
    ${'a member class which is let'} | ${() => ClassVar.of('I', { memberClass: true, mutable: true })}
    ${'a doc which is no string'}    | ${() => ClassVar.of('x', { doc: /** @type {*} */ (1) })}
  `('rejects $what', ({ make }) => {
    expect(make).toThrow(FlanArgError);
  });

  test('survives `withoutSpans()`, losing its span', () => {
    const v    = ClassVar.of('I', { memberClass: true, span: { start: 0 } });
    const bare = /** @type {ClassVar} */ (FlanAst.withoutSpans(v));

    expect(bare).toBeInstanceOf(ClassVar);
    expect(bare.span).toBeNull();
    expect(bare.memberClass).toBe(true);
  });
});
