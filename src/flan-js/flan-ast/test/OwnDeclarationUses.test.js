import { Fval1Parser } from '@this/codec-fval1';
import { FabricInt } from '@this/data-model';
import { FlanArgError, FlanAstError } from '@this/error';
import { FlanAst } from '@this/flan-ast';

import { Arg } from '#x/Arg';
import { Block } from '#x/Block';
import { Function as FunctionNode } from '#x/Function';
import { Literal } from '#x/Literal';
import { OwnDeclarationUses } from '#x/OwnDeclarationUses';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';

// Small builders for hand-made trees.
const one = () => Literal.of(new FabricInt(1n));
const ref = (/** @type {string} */ name) => VarRef.of(name);
const def = (/** @type {string} */ name, /** @type {*} */ expr) =>
  VarDef.of(name, expr);
const block = (/** @type {Array<*>} */ vars, /** @type {*} */ result,
    /** @type {Array<*>} */ funcs = []) =>
  Block.of([], result, null, null, vars, funcs);
const fn = (/** @type {?string} */ name, /** @type {Array<string>} */ argDecls,
    /** @type {*} */ body) =>
  FunctionNode.of(name, argDecls.map((a) => Arg.of(a, 'required')), body);

describe('OwnDeclarationUses.firstOf()', () => {
  test('finds a use of a name in its own declaration\'s expression', () => {
    const node = ref('a');
    const tree = block([def('a', node)], ref('a'));

    expect(OwnDeclarationUses.firstOf(tree)).toStrictEqual({
      name: 'a', node, path: ['vars', 0, 'expr'], span: null
    });
  });

  test('finds one in a function in the expression', () => {
    const tree = block([def('f', fn(null, ['x'], ref('f')))], ref('f'));

    expect(OwnDeclarationUses.firstOf(tree)?.path)
      .toStrictEqual(['vars', 0, 'expr', 'expr']);
  });

  test('finds an assignment of the name in the expression', () => {
    const inner = Block.of([VarSet.of('n', one())], one());
    const tree  = block([def('n', inner)], ref('n'));

    expect(OwnDeclarationUses.firstOf(tree)?.path)
      .toStrictEqual(['vars', 0, 'expr', 'statements', 0]);
  });

  test('finds one in an inner declaration\'s expression', () => {
    const tree = block([def('a', block([def('b', ref('a'))], ref('b')))],
      ref('a'));

    expect(OwnDeclarationUses.firstOf(tree)?.path)
      .toStrictEqual(['vars', 0, 'expr', 'vars', 0, 'expr']);
  });

  test('finds one in an inner block\'s variable which its function of '
      + 'the name does not hide', () => {
    const inner = block([def('b', ref('a'))], ref('b'),
      [fn('a', [], one())]);
    const tree  = block([def('a', inner)], ref('a'));

    expect(OwnDeclarationUses.firstOf(tree)?.name).toBe('a');
  });

  test('finds none where a binding in the expression hides the name', () => {
    // A declared argument; a function's own name; an inner block's declaration,
    // before a later one's expression and in the block's result; and an
    // inner block's function, in the block's result.
    for (const expr of [
      fn(null, ['a'], ref('a')),
      fn('a', [], ref('a')),
      block([def('a', one()), def('b', ref('a'))], ref('b')),
      block([], ref('a'), [fn('a', [], one())]),
      fn(null, ['a'], block([def('b', ref('a'))], ref('a')))
    ]) {
      expect(OwnDeclarationUses.firstOf(block([def('a', expr)], ref('a'))))
        .toBeNull();
    }
  });

  test('finds none for a use before or after the declaration', () => {
    const tree = block([def('a', ref('b')), def('b', ref('a'))], ref('b'));

    expect(OwnDeclarationUses.firstOf(tree)).toBeNull();
  });

  test('finds none for a function statement\'s use of its own name', () => {
    const tree = block([], ref('f'), [fn('f', [], ref('f'))]);

    expect(OwnDeclarationUses.firstOf(tree)).toBeNull();
  });

  test('words the message as the parser does', () => {
    const at = { node: ref('x'), path: [], span: null };

    expect(OwnDeclarationUses.messageOf({ name: 'x', ...at }))
      .toBe('Cannot use `x` in its own declaration.');
    expect(OwnDeclarationUses.messageOf({ name: 'a b', ...at }))
      .toBe('Cannot use `#ident("a b")` in its own declaration.');
  });

  test('throws for a non-node', () => {
    expect(() => OwnDeclarationUses.firstOf(/** @type {*} */ ('x')))
      .toThrow(FlanArgError);
  });
});

describe('reading an AST from data', () => {
  test('throws for a `VarDef` whose `expr` uses its `name`', () => {
    const read = () => FlanAst.programFromValue(Fval1Parser.parseOne(
      '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { '
      + 'statements: [], vars: [#core.flan.ast.VarDef@1 { name: @a, '
      + 'expr: #core.flan.ast.VarRef@1 { name: @a } }], '
      + 'result: #core.flan.ast.VarRef@1 { name: @a } } }'));

    expect(read).toThrow(FlanAstError);
    expect(read).toThrow(
      'At `body.vars[0].expr`: Cannot use `a` in its own declaration.');
  });
});

describe('OwnDeclarationUses.allOf()', () => {
  test('finds every use, in order', () => {
    const tree = block([
      def('a', block([def('b', ref('a'))], ref('a'))), def('c', ref('a')),
      def('d', ref('d'))
    ], ref('d'));

    expect(OwnDeclarationUses.allOf(tree).map(({ path }) => path))
      .toStrictEqual([
        ['vars', 0, 'expr', 'vars', 0, 'expr'], ['vars', 0, 'expr', 'result'],
        ['vars', 2, 'expr']
      ]);
  });

  test('finds none where there is none', () => {
    expect(OwnDeclarationUses.allOf(ref('a'))).toStrictEqual([]);
  });
});
