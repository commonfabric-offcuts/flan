import { FabricInt } from '@this/data-model';
import {
  Block, Call, FlanAst, Function as FunctionNode, Literal, Program, VarDef,
  VarRef
} from '@this/flan-ast';

describe('FlanAst.nearestSpanOf()', () => {
  const SPAN   = { path: 'p', start: 0, length: 90 };
  const useOf  = (/** @type {?object} */ span = null) => VarRef.of('x', span);
  const progOf = (/** @type {*} */ body) => Program.of([], body, SPAN);

  test('is the node\'s own span, with the path it inherits', () => {
    const use = useOf({ start: 5, length: 1 });

    expect(FlanAst.nearestSpanOf(progOf(use), use))
      .toEqual({ path: 'p', start: 5, length: 1 });
  });

  test('is the root\'s, where nothing nearer has one', () => {
    const use = useOf();

    expect(FlanAst.nearestSpanOf(progOf(Block.of([], use)), use))
      .toEqual(SPAN);
  });

  test('is that of a part which is not an expression', () => {
    const use = useOf();
    const def = VarDef.of('y', use, { start: 7, length: 20 });

    expect(FlanAst.nearestSpanOf(
      progOf(Block.of([], null, { start: 1, length: 80 }, null, [def])), use))
      .toEqual({ path: 'p', start: 7, length: 20 });
  });

  test('is that of the function it is in, a path of its own kept', () => {
    const use  = useOf();
    const span = { path: 'q', start: 7, length: 20 };

    expect(FlanAst.nearestSpanOf(
      progOf(Call.of(FunctionNode.of(null, [], use, span), 'op ()', [])), use))
      .toEqual(span);
  });

  test('is the root\'s for a node which is not in the tree', () => {
    expect(FlanAst.nearestSpanOf(
      progOf(Literal.of(new FabricInt(1n))), useOf())).toEqual(SPAN);
  });

  test('is `null` where nothing has one', () => {
    const use = useOf();

    expect(FlanAst.nearestSpanOf(Program.of([], use), use)).toBeNull();
  });

  test('does not look into an AST which a literal holds', () => {
    const use = useOf();

    expect(FlanAst.nearestSpansOf(progOf(Literal.of(use))).has(use))
      .toBe(false);
  });
});
