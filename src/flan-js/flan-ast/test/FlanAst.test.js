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

describe('FlanAst.withPathWhereNone()', () => {
  const START  = { start: 5, length: 1 };
  const useOf  = (/** @type {?object} */ span = null) => VarRef.of('x', span);
  const progOf = (/** @type {*} */ body, /** @type {?object} */ span) =>
    FlanAst.withPathWhereNone(Program.of([], body, span), 'p');

  test('gives the path to the outermost span alone, for the rest to inherit', () => {
    const { body, span } = progOf(useOf(START), { start: 0, length: 9 });

    expect(span).toEqual({ path: 'p', start: 0, length: 9 });
    expect(body.span).toEqual(START);
  });

  test('gives the path to each span with none around it', () => {
    const inner   = Call.of(useOf(START), 'foo', [], { start: 4, length: 9 });
    const program = progOf(Block.of([], inner), null);
    const { result, span } = /** @type {*} */ (program.body);

    expect(program.span).toBeNull();
    expect(span).toBeNull();
    expect(result.span).toEqual({ path: 'p', start: 4, length: 9 });
    expect(result.target.span).toEqual(START);
  });

  test('keeps the paths which there are', () => {
    const own = { path: 'q', ...START };

    expect(progOf(useOf(START), { path: 'q' }).span).toEqual({ path: 'q' });
    expect(progOf(useOf(START), { path: 'q' }).body.span).toEqual(START);
    expect(progOf(useOf(own), { start: 0 }).span)
      .toEqual({ path: 'p', start: 0 });
    expect(progOf(useOf(own), { start: 0 }).body.span).toEqual(own);
  });

  test('gives none to a program with no spans', () => {
    const { body, span } = progOf(useOf(), null);

    expect(span).toBeNull();
    expect(body.span).toBeNull();
  });
});
