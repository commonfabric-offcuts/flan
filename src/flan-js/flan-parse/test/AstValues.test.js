import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricPickle, FabricRecord, FabricSymbol } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  Block, Call, FlanAst, Literal, VarDef, VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/**
 * Writes a node in compact FVAL1.
 *
 * @param {FabricPickle} node The node.
 * @returns {string} The text.
 */
const fval1 = (node) =>
  Fval1Stringifier.stringify(node, Fval1Stringifier.COMPACT);

/** @type {string} The tag namespace, for short. */
const T = 'core.flan.ast';

describe('Flan AST nodes as values', () => {
  describe('each type is a pickle with its tag and payload', () => {
    const x   = `#${T}.VarRef@1{name:@x}`;
    const one = `#${T}.Literal@1{value:1}`;
    const I   = `#${T}.Intrinsics@1(null)`;

    // A spread's operand `x`, converted as the spread's syntax converts it,
    // to the class the intrinsics object's getter gives.
    const spreadOf = (className) => `#${T}.Call@1{args:[${x},`
      + `#${T}.Call@1{args:[],name:@"get ${className}",target:${I}}],`
      + `name:@"infix as",target:${I}}`;
    const xa = spreadOf('Array');
    const xr = spreadOf('Record');

    // The block an optional argument, element, or value of `x` is.
    const opt      = `#${T}.VarRef@1{name:@"opt value"}`;
    const optBlock = `#${T}.Block@1{result:#${T}.If@1{`
      + `else:#${T}.Call@1{args:[${opt}],name:@array,target:${I}},`
      + `test:#${T}.IsVoid@1{expr:${opt}},then:#${T}.Literal@1{value:[]}},`
      + `statements:[],vars:[#${T}.VarDef@1{expr:${x},name:@"opt value",`
      + 'opt:true}]}';

    test.each([
      ['a variable', 'x', x],
      ['a literal', '1', one],
      ['a getter call', 'x.a',
        `#${T}.Call@1{args:[],name:@"get a",target:${x}}`],
      ['a bracket form', 'x[0]',
        `#${T}.Call@1{args:[#${T}.Literal@1{value:0}],name:@"op []",`
        + `target:${x}}`],
      ['a call', 'x(1)',
        `#${T}.Call@1{args:[${one}],name:@"op ()",target:${x}}`],
      ['a method call with a spread: an `Apply`', 'x.f(1, ...x)',
        `#${T}.Apply@1{args:#${T}.Call@1{args:[${xa}],name:@concat,`
        + `target:#${T}.Literal@1{value:[1]}},name:@f,target:${x}}`],
      ['a call of just a spread: an `Apply` of its operand', 'x(...x)',
        `#${T}.Apply@1{args:${xa},name:@"op ()",target:${x}}`],
      ['a chain of forms', 'x.a[0]',
        `#${T}.Call@1{args:[#${T}.Literal@1{value:0}],name:@"op []",`
        + `target:#${T}.Call@1{args:[],name:@"get a",target:${x}}}`],
      ['a parenthesized expression, which is its inner one', '((x))', x],
      ['an array with expressions in it: the calls it desugars to',
        '[1, (x), hole * 2, hole * (x)]',
        `#${T}.Call@1{args:[`
        + `#${T}.Literal@1{value:[hole*2]},`
        + `#${T}.Call@1{args:[${x}],name:@emptyArray,target:${I}}],`
        + `name:@concat,target:#${T}.Call@1{args:[${x}],name:@append,`
        + `target:#${T}.Literal@1{value:[1]}}}`],
      ['an array with a spread among elements: `concat` and `append`',
        '[(x), ...x, (x), x.a]',
        `#${T}.Call@1{args:[${x},`
        + `#${T}.Call@1{args:[],name:@"get a",target:${x}}],name:@append,`
        + `target:#${T}.Call@1{args:[${xa}],name:@concat,`
        + `target:#${T}.Call@1{args:[${x}],name:@array,target:${I}}}}`],
      ['an array of computed elements only: a call of `array`', '[(x), x.a]',
        `#${T}.Call@1{args:[${x},`
        + `#${T}.Call@1{args:[],name:@"get a",target:${x}}],`
        + `name:@array,target:${I}}`],
      ['an array with indexed entries: `with` and `without`',
        '[1, 0: (x), 2: hole, 3: hole]',
        `#${T}.Call@1{args:[#${T}.Literal@1{value:2},#${T}.Literal@1{value:3}],`
        + `name:@without,target:#${T}.Call@1{args:[#${T}.Literal@1{value:0},`
        + `${x}],name:@with,target:#${T}.Literal@1{value:[1]}}}`],
      ['an indexed entry with an optional value: an `Apply` of `with`',
        '[0: ?x]',
        `#${T}.Apply@1{args:#${T}.Call@1{args:[${optBlock}],`
        + `name:@concat,target:#${T}.Literal@1{value:[0]}},name:@with,`
        + `target:#${T}.Literal@1{value:[]}}`],
      ['a record with an optional entry: an `Apply` of `with`', '{ a: ?x }',
        `#${T}.Apply@1{args:#${T}.Call@1{args:[${optBlock}],`
        + `name:@concat,target:#${T}.Literal@1{value:[@a]}},name:@with,`
        + `target:#${T}.Literal@1{value:{}}}`],
      ['an array beginning with a spread', '[...x, (x)]',
        `#${T}.Call@1{args:[${x}],name:@append,`
        + `target:#${T}.Call@1{args:[${xa}],name:@concat,`
        + `target:#${T}.Literal@1{value:[]}}}`],
      ['a call with a spread among arguments: `concat` and `append`',
        'x.f(1, ...x, (x))',
        `#${T}.Apply@1{args:#${T}.Call@1{args:[${x}],name:@append,`
        + `target:#${T}.Call@1{args:[${xa}],name:@concat,`
        + `target:#${T}.Literal@1{value:[1]}}},name:@f,target:${x}}`],
      ['an array whose expressions are all literals: a literal', '[(1), [(2)]]',
        `#${T}.Literal@1{value:[1,[2]]}`],
      ['a record with expressions in it: the calls it desugars to',
        '{ a: (x), b: delete, ...x, (x): 1 }',
        `#${T}.Call@1{args:[${x},${one}],name:@with,`
        + `target:#${T}.Call@1{args:[${xr}],name:@overlay,`
        + `target:#${T}.Call@1{args:[#${T}.Literal@1{value:@b}],name:@without,`
        + `target:#${T}.Call@1{args:[#${T}.Literal@1{value:@a},${x}],`
        + `name:@record,target:${I}}}}}`],
      ['a record with literal stretches: `Literal` pieces, overlaid',
        '{ a: 1, b: (x), c: 2, d: 3 }',
        `#${T}.Call@1{args:[#${T}.Literal@1{value:{c:2,d:3}}],name:@overlay,`
        + `target:#${T}.Call@1{args:[#${T}.Literal@1{value:@b},${x}],`
        + `name:@with,target:#${T}.Literal@1{value:{a:1}}}}`],
      ['a record beginning with a spread', '{ ...x, a: delete }',
        `#${T}.Call@1{args:[#${T}.Literal@1{value:@a}],name:@without,`
        + `target:#${T}.Call@1{args:[${xr}],name:@overlay,`
        + `target:#${T}.Literal@1{value:{}}}}`],
      ['a record of computed pairs only: a call of `record`', '{ (x): (x) }',
        `#${T}.Call@1{args:[${x},${x}],name:@record,target:${I}}`],
      ['a record whose expressions are all literals: a literal',
        '{ a: (1), b: { c: (2) } }',
        `#${T}.Literal@1{value:{a:1,b:{c:2}}}`],
      ['a pickle with an expression in it: a call of `pickle`',
        '#"t" (x)',
        `#${T}.Call@1{args:[#${T}.Literal@1{value:@t},${x}],`
        + `name:@pickle,target:#${T}.Intrinsics@1(null)}`],
      ['a `void` wrangler', 'x ?? 1',
        `#${T}.VoidWrangler@1{operands:[${x},${one}]}`],
      ['a prefix operator', '!x',
        `#${T}.Call@1{args:[],name:@"op !",target:${x}}`],
      ['a comparison operator', 'x == 1',
        `#${T}.Call@1{args:[${x},${one}],name:@"infix ==",`
        + `target:#${T}.Intrinsics@1(null)}`]
    ])('%s', (name_unused, source, expected) => {
      const node = FlanParser.parseExpression(source);

      expect(node).toBeInstanceOf(FabricPickle);
      expect(fval1(FlanAst.withoutSpans(node))).toBe(expected);
    });

    test('a program with a declaration', () => {
      const program = FlanParser.parseBlock('const a = 1; a');

      expect(fval1(FlanAst.withoutSpans(program))).toBe(`#${T}.Block@1{`
        + `statements:[#${T}.VarRef@1{name:@a}],`
        + `vars:[#${T}.VarDef@1{expr:#${T}.Literal@1{value:1},name:@a}]}`);
    });
  });

  test('round-trips through FVAL1 to an equal value', () => {
    for (const source of [
      'const a = [1, (it), hole * 2, { b: delete, ...it }]; a.f(...it)[0]',
      'it ?? 1 ?? -it.x; (!it) == #"t" (it); it(1, it.g)',
      '#ident("a b").c; "😀".length'
    ]) {
      const program = FlanParser.parseBlock(source, 'some/path');
      const text    = Fval1Stringifier.stringify(program);
      const back    = Fval1Parser.parseOne(text);

      expect(back).not.toBeInstanceOf(Block);
      expect(back.equals(program)).toBe(true);
      expect(program.equals(back)).toBe(true);
      expect(Fval1Stringifier.stringify(back)).toBe(text);
    }
  });

  test('holds names as symbols, which the getters give as strings', () => {
    const ref    = VarRef.of('two words');
    const def    = VarDef.of('n', ref);
    const getter = Call.of(ref, 'get length', []);
    const method = Call.of(ref, 'op !', []);

    for (const node of [ref, def, getter, method]) {
      const payload = /** @type {FabricRecord} */ (node.payload);
      const name    = payload.getElseNull('name');

      expect(name).toBeInstanceOf(FabricSymbol);
      expect(/** @type {FabricSymbol} */ (name).string).toBe(node.name);
      expect(typeof node.name).toBe('string');
    }

    expect(fval1(ref)).toBe(`#${T}.VarRef@1{name:@"two words"}`);
  });

  test('gives an optional `VarDef` `opt: true`, and others none', () => {
    const plain = VarDef.of('n', VarRef.of('x'));
    const opt   = VarDef.of('n', VarRef.of('x'), null, true);

    expect(plain.opt).toBe(false);
    expect(opt.opt).toBe(true);
    expect(fval1(plain))
      .toBe(`#${T}.VarDef@1{expr:#${T}.VarRef@1{name:@x},name:@n}`);
    expect(fval1(opt)).toBe(
      `#${T}.VarDef@1{expr:#${T}.VarRef@1{name:@x},name:@n,opt:true}`);
    expect(/** @type {*} */ (FlanAst.withoutSpans(
      VarDef.of('n', VarRef.of('x'), { start: 0 }, true))).opt)
      .toBe(true);
    // @ts-expect-error: not a `boolean`, on purpose
    expect(() => VarDef.of('n', VarRef.of('x'), null, 1))
      .toThrow(FlanArgError);
  });

  test('is equal to a plain pickle with its tag and payload', () => {
    const node  = VarRef.of('x');
    const plain = new FabricPickle(VarRef.TAG, node.payload);

    expect(node.tag.string).toBe(`${T}.VarRef@1`);
    expect(node.equals(plain)).toBe(true);
    expect(plain.equals(node)).toBe(true);
    expect(node.equals(VarRef.of('y'))).toBe(false);
    expect(node.equals(VarRef.of('x', { path: 'p', start: 0, length: 1 })))
      .toBe(false);
  });

  test('holds a literal\'s value as it is, a node included', () => {
    const inner   = VarRef.of('x');
    const literal = Literal.of(inner);

    expect(literal.value).toBe(inner);
    expect(fval1(literal))
      .toBe(`#${T}.Literal@1{value:#${T}.VarRef@1{name:@x}}`);

    const back = /** @type {FabricPickle} */ (Fval1Parser.parseOne(
      Fval1Stringifier.stringify(literal)));
    const value = /** @type {FabricRecord} */ (back.payload).getElseNull('value');

    expect(back.equals(literal)).toBe(true);
    expect(value?.equals(inner)).toBe(true);
  });

  test('gives a record literal\'s key a symbol `Literal` with the key\'s span', () => {
    const node = /** @type {Call} */ (FlanParser.parseExpression('{ a: (x) }'));
    const [key, value] = /** @type {Array<*>} */ (node.args);

    expect(node.name).toBe('record');
    expect(key.kind).toBe('literal');
    expect(key.value.equals(new FabricSymbol('a'))).toBe(true);
    expect(key.span).toStrictEqual({ start: 2, length: 1 });
    expect(value.kind).toBe('varRef');

    // A record starting with a spread or a `delete` entry starts from the empty
    // record, a `Literal`, which has no text of its own.
    const start = /** @type {Call} */ (/** @type {Call} */ (
      FlanParser.parseExpression('{ ...x, b: delete }')).target).target;

    expect(start.kind).toBe('literal');
    expect(/** @type {*} */ (start).value.size).toBe(0);
    expect(start.span).toBe(null);
  });

  test('checks a span', () => {
    for (const span of [
      { path: 1, start: 0, length: 0 },
      { path: 'p', start: -1, length: 0 },
      { path: 'p', start: 0, length: 1.5 },
      { start: '0' },
      'p:0:1'
    ]) {
      expect(() => VarRef.of('x', /** @type {*} */ (span)))
        .toThrow(FlanArgError);
    }

    const span = VarRef.of('x', { path: 'p', start: 2, length: 1 }).span;

    expect(span).toStrictEqual({ path: 'p', start: 2, length: 1 });
    expect(Object.isFrozen(span)).toBe(true);
  });

  test('takes a span with any of its fields', () => {
    for (const span of [
      { path: 'p' }, { start: 2 }, { start: 2, length: 1 }, { length: 1 },
      { path: 'p', start: 2 }
    ]) {
      const node = VarRef.of('x', span);

      expect(node.span).toStrictEqual(span);
      expect(Object.isFrozen(node.span)).toBe(true);
    }

    expect(fval1(VarRef.of('x', { start: 2 })))
      .toBe(`#${T}.VarRef@1{name:@x,span:{start:2}}`);
    expect(VarRef.of('x', {}).span).toBe(null);
    expect(VarRef.of('x', {}).equals(VarRef.of('x'))).toBe(true);
  });

  test('gives a node another span, its inside unchanged', () => {
    const program = FlanParser.parseBlock('it.a(1); [(it), 2]');
    const moved   = FlanAst.withSpan(program, { path: 'q', start: 7 });
    const pathed  = FlanAst.withPath(program.statements[1], 'r');

    expect(moved).toBeInstanceOf(Block);
    expect(moved.span).toStrictEqual({ path: 'q', start: 7 });
    expect(moved.statements).toStrictEqual(program.statements);
    expect(FlanAst.withSpan(program, null).span).toBe(null);
    expect(pathed.span)
      .toStrictEqual({ path: 'r', ...program.statements[1].span });
    expect(FlanAst.withoutSpans(pathed)
      .equals(FlanAst.withoutSpans(program.statements[1]))).toBe(true);
  });

  describe('spans', () => {
    /**
     * Gets the text a span covers.
     *
     * @param {string} source The source.
     * @param {{ start: number, length: number }} span The span.
     * @returns {string} The text.
     */
    const textOf = (source, span) =>
      [...source].slice(span.start, span.start + span.length).join('');

    /**
     * Visits a node and every node inside it.
     *
     * @param {*} node The node.
     * @param {(node: *) => void} visit What to do with each.
     */
    const walk = (node, visit) => {
      if ((node === null) || (typeof node !== 'object')) {
        return;
      } else if (Array.isArray(node)) {
        for (const each of node) {
          walk(each, visit);
        }
        return;
      }

      visit(node);

      for (const key of ['vars', 'funcs', 'statements', 'result', 'expr',
        'target', 'args', 'operands']) {
        walk(node[key], visit);
      }
    };

    test.each([
      ['it.f(1, (it), ...it[2])', [
        'block: it.f(1, (it), ...it[2])', 'apply: it.f(1, (it), ...it[2])',
        'varRef: it', 'call: (1, (it), ...it[2])', 'call: 1, (it)',
        'literal: 1', 'varRef: it',
        // The spread's conversion,
        // `intrinsics."infix as"(it[2], intrinsics.Array)`, at its operand.
        'call: it[2]', 'intrinsics', 'call: it[2]', 'varRef: it',
        'literal: 2', 'call', 'intrinsics'
      ]],
      ['const x = [1, (it), hole * 2, { a: delete, b: it.c }]; x.length', [
        'block: const x = [1, (it), hole * 2, { a: delete, b: it.c }]; '
           + 'x.length',
        'varDef: const x = [1, (it), hole * 2, { a: delete, b: it.c }]',
        'call: [1, (it), hole * 2, { a: delete, b: it.c }]',
        'call: 1, (it), hole * 2', 'call: 1, (it)', 'literal: 1', 'varRef: it',
        'literal: hole * 2',
        'call: { a: delete, b: it.c }', 'call: a: delete', 'literal',
        'literal: a', 'literal: b', 'call: it.c', 'varRef: it',
        'call: x.length', 'varRef: x'
      ]],
      ['it[0] ?? 5 ?? it.q', [
        'block: it[0] ?? 5 ?? it.q', 'voidWrangler: it[0] ?? 5 ?? it.q',
        'call: it[0]', 'varRef: it', 'literal: 0', 'literal: 5', 'call: it.q',
        'varRef: it'
      ]],
      ['!it; 1 ==  it', [
        'block: !it; 1 ==  it', 'call: !it', 'varRef: it', 'call: 1 ==  it',
        'intrinsics', 'literal: 1', 'varRef: it'
      ]],
      ['[[1, 2], #"t" ([3, (it)]), { a: [4], b: (it) }, #"u" (5)]', [
        'block: [[1, 2], #"t" ([3, (it)]), { a: [4], b: (it) }, #"u" (5)]',
        'call: [[1, 2], #"t" ([3, (it)]), { a: [4], b: (it) }, #"u" (5)]',
        'call: [1, 2], #"t" ([3, (it)]), { a: [4], b: (it) }',
        'literal: [1, 2]',
        'call: #"t" ([3, (it)])', 'intrinsics', 'literal: "t"',
        'call: [3, (it)]', 'literal: 3', 'varRef: it',
        'call: { a: [4], b: (it) }', 'literal: a: [4]', 'literal: b',
        'varRef: it',
        'literal: #"u" (5)'
      ]],
      ['[hole, hole * 3, (it), hole, hole * (it)]', [
        'block: [hole, hole * 3, (it), hole, hole * (it)]',
        'call: [hole, hole * 3, (it), hole, hole * (it)]',
        'call: hole, hole * 3, (it)', 'literal: hole, hole * 3',
        'varRef: it', 'literal: hole', 'call: hole * (it)', 'intrinsics',
        'varRef: it'
      ]],
      ['it.f(\n  1,\n  it.g\n)', [
        'block: it.f(\n  1,\n  it.g\n)', 'call: it.f(\n  1,\n  it.g\n)',
        'varRef: it', 'literal: 1', 'call: it.g', 'varRef: it'
      ]]
    ])('give each node of `%s` the text it is parsed from', (source, expected) => {
      const program = FlanParser.parseBlock(source, 'the/path');
      const got     = [];

      walk(program, (node) => {
        const { kind, span } = node;

        if (span === null) {
          got.push(kind);
        } else {
          // The program alone has the path, which the others inherit.
          expect(span.path).toBe(
            (kind === 'block') ? 'the/path' : undefined);
          got.push(`${kind}: ${textOf(source, span)}`);
        }
      });

      expect(got).toStrictEqual(expected);
    });

    test('fold runs of holes counted by a number into the literal stretch they are in', () => {
      const program = FlanParser.parseBlock('[hole, hole * 2, (it)]', 'p');
      const call    = /** @type {*} */ (program.statements[0]);

      // `[hole * 3].append(it)`.
      expect(call.kind).toBe('call');
      expect(call.name).toBe('append');
      expect(call.target.kind).toBe('literal');
      expect(call.target.value).toStrictEqual(
        Fval1Parser.parseOne('[hole * 3]'));
      expect(call.target.span).toStrictEqual({ start: 1, length: 14 });
      expect(call.args.length).toBe(1);
      expect(call.args[0].kind).toBe('varRef');
    });

    test('make a run of holes counted by an expression a call of `emptyArray`', () => {
      const program = FlanParser.parseBlock('[1, hole * (it)]', 'p');
      const call    = /** @type {*} */ (program.statements[0]);
      const run     = call.args[0];

      expect(run.kind).toBe('call');
      expect(run.name).toBe('emptyArray');
      expect(run.target.kind).toBe('intrinsics');
      expect(run.span).toStrictEqual({ start: 4, length: 11 });
      expect(run.args[0].kind).toBe('varRef');
    });

    test('leave a literal array with runs of holes as FVAL1 reads it', () => {
      const text    = '[hole, hole * 2, 1, hole]';
      const program = FlanParser.parseBlock(text, 'p');
      const literal = /** @type {*} */ (program.statements[0]);

      expect(literal.kind).toBe('literal');
      expect(literal.value.equals(Fval1Parser.parseOne(text))).toBe(true);
      expect(literal.span).toStrictEqual({ start: 0, length: text.length });
    });

    test('stand in for source text, which no node keeps', () => {
      const program = FlanParser.parseBlock(
        'const a = it.f(it[0], it); [(a)] ?? a.g(...it)', 'p');
      const [decl]        = /** @type {*} */ (program.vars);
      const [expr]        = /** @type {*} */ (program.statements);
      const method        = decl.expr;
      const [arg, other]  = method.args;
      const wrangler      = expr;
      const apply         = wrangler.operands[1];

      expect('text' in decl).toBe(false);
      expect('text' in method).toBe(false);
      expect('text' in arg).toBe(false);
      expect('text' in other).toBe(false);
      expect('text' in apply).toBe(false);
      expect('text' in wrangler).toBe(false);
      expect('texts' in wrangler).toBe(false);
    });

    test('count code points, from the start of the source', () => {
      const program = FlanParser.parseBlock('"😀😀".x[0]', 'p');
      const outer   = /** @type {*} */ (program.statements[0]);

      expect(program.span).toStrictEqual({ path: 'p', start: 0, length: 9 });
      expect(outer.span).toStrictEqual({ start: 0, length: 9 });
      expect(outer.target.span).toStrictEqual({ start: 0, length: 6 });
      expect(outer.args[0].span).toStrictEqual({ start: 7, length: 1 });
    });

    test('come from a source given in chunks as from the whole text', () => {
      const text   = 'it.a("😀", it[0]) ?? [1, (it.b)]';
      const whole  = FlanParser.parseBlock(text, 'p');
      const chunks = FlanParser.parseBlock(
        ['it.a("', '😀', '", it[0]', ') ?? [1, (it', '.b)]'][Symbol.iterator](),
        'p');

      expect(chunks.equals(whole)).toBe(true);
    });

    test('have no path in a parse with no path', () => {
      const program = FlanParser.parseBlock('it.a; it[0] ?? [1, (it)]');

      walk(program, (node) => {
        if (node.kind === 'intrinsics') {
          // An `Intrinsics` node has no text, and so no span.
          expect(node.span).toBe(null);
          return;
        }

        expect(node.span).not.toBe(null);
        expect(node.span.path).toBeUndefined();
        expect(typeof node.span.start).toBe('number');
      });
    });

    test('are what `FlanAst.withoutSpans()` drops', () => {
      const source  = 'const a = [1, (it), { b: delete }]; a.f(...it) ?? -a[0]';
      const program = FlanParser.parseBlock(source, 'p');
      const bare    = FlanAst.withoutSpans(program);

      expect(bare.equals(program)).toBe(false);
      expect(bare.equals(FlanAst.withoutSpans(FlanParser.parseBlock(
        `  ${source}`, 'q')))).toBe(true);
      expect(fval1(bare)).not.toContain('span');
      expect(bare.statements[0].kind).toBe(program.statements[0].kind);
    });
  });
});
