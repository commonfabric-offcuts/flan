import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricPickle, FabricRecord, FabricSymbol } from '@this/data-model';
import { FlanArgError } from '@this/error';
import {
  Block, Call, FlanAst, Literal, Message, VarDef, VarRef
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

    /**
     * Writes a `Call` whose message is a `Message` node, as FVAL1 does.
     *
     * @param {string} target The target's text.
     * @param {string} name The name's text, as a symbol's after its `@`.
     * @param {string} args The arguments' texts, joined by `,`.
     * @returns {string} The text.
     */
    const call = (target, name, args) =>
      `#${T}.Call@1{message:#${T}.Message@1{args:[${args}],name:@${name}},`
      + `target:${target}}`;

    /**
     * Writes a `Call` whose message is made as it runs: the call of the
     * intrinsic `message` with the name and the arguments' expression.
     *
     * @param {string} target The target's text.
     * @param {string} name The name's text, as a symbol's after its `@`.
     * @param {string} args The arguments' expression's text.
     * @returns {string} The text.
     */
    const applied = (target, name, args) => `#${T}.Call@1{message:`
      + call(I, 'message', `#${T}.Literal@1{value:@${name}},${args}`)
      + `,target:${target}}`;

    // A spread's operand `x`, converted as the spread's syntax converts it,
    // to the class the intrinsics object's getter gives.
    const spreadOf = (className) =>
      call(I, '"infix as"', `${x},${call(I, `"get ${className}"`, '')}`);
    const xa = spreadOf('Array');
    const xr = spreadOf('Record');

    // The block an optional argument, element, or value of `x` is.
    const opt      = `#${T}.VarRef@1{name:@"opt value"}`;
    const optBlock = `#${T}.Block@1{result:#${T}.If@1{`
      + `else:${call(I, 'array', opt)},`
      + `test:#${T}.IsVoid@1{expr:${opt}},then:#${T}.Literal@1{value:[]}},`
      + `statements:[],vars:[#${T}.VarDef@1{expr:${x},name:@"opt value",`
      + 'opt:true}]}';
    const lit = (text) => `#${T}.Literal@1{value:${text}}`;

    test.each([
      ['a variable', 'x', x],
      ['a literal', '1', one],
      ['a getter call', 'x.a', call(x, '"get a"', '')],
      ['a bracket form', 'x[0]', call(x, '"op []"', lit('0'))],
      ['a call', 'x(1)', call(x, '"op ()"', one)],
      ['a method call with a spread: its message made as it runs',
        'x.f(1, ...x)',
        applied(x, 'f', call(lit('[]'), 'concat', `${lit('[1]')},${xa}`))],
      ['a call of just a spread: its message made of its operand', 'x(...x)',
        applied(x, '"op ()"', xa)],
      ['an application of a message: the call of its form', 'x(*#.f(1))',
        call(x, 'f', one)],
      ['an application of a message made as it runs', 'x(*x)',
        `#${T}.Call@1{message:${x},target:${x}}`],
      ['a message of a shape known as written: a `Message`', '#.f(1, k: x)',
        `#${T}.Message@1{args:[${one}],keywords:[@k,${x}],name:@f}`],
      ['a chain of forms', 'x.a[0]',
        call(call(x, '"get a"', ''), '"op []"', lit('0'))],
      ['a parenthesized expression, which is its inner one', '((x))', x],
      ['an array with expressions in it: the calls it desugars to',
        '[1, (x), hole * 2, hole * (x)]',
        call(lit('[]'), 'concat', `${call(I, 'array', `${one},${x}`)},`
          + `${lit('[hole*2]')},${call(I, 'emptyArray', x)}`)],
      ['an array with a spread among elements: one call of `concat`',
        '[(x), ...x, (x), x.a]',
        call(lit('[]'), 'concat', `${call(I, 'array', x)},${xa},`
          + call(I, 'array', `${x},${call(x, '"get a"', '')}`))],
      ['an array of literal and computed elements: a call of `array`',
        '[1, (x)]',
        call(I, 'array', `${one},${x}`)],
      ['an array of computed elements only: a call of `array`', '[(x), x.a]',
        call(I, 'array', `${x},${call(x, '"get a"', '')}`)],
      ['an array with indexed entries: `with` and `without`',
        '[1, 0: (x), 2: hole, 3: hole]',
        call(call(call(lit('[]'), 'concat', lit('[1]')), 'with',
          `${lit('0')},${x}`), 'without', `${lit('2')},${lit('3')}`)],
      ['an indexed entry with an optional value: a call of `with`',
        '[0: ?x]',
        applied(lit('[]'), 'with',
          call(lit('[]'), 'concat', `${lit('[0]')},${optBlock}`))],
      ['a record with an optional entry: a call of `with`', '{ a: ?x }',
        applied(lit('{}'), 'with',
          call(lit('[]'), 'concat', `${lit('[@a]')},${optBlock}`))],
      ['an array beginning with a spread', '[...x, (x)]',
        call(lit('[]'), 'concat', `${xa},${call(I, 'array', x)}`)],
      ['a call with a spread among arguments: one call of `concat`',
        'x.f(1, ...x, (x))',
        applied(x, 'f', call(lit('[]'), 'concat',
          `${lit('[1]')},${xa},${call(I, 'array', x)}`))],
      ['an array whose expressions are all literals: a literal', '[(1), [(2)]]',
        lit('[1,[2]]')],
      ['a record with expressions in it: the calls it desugars to',
        '{ a: (x), b: delete, ...x, (x): 1 }',
        call(call(call(lit('{}'), 'overlay',
          call(I, 'record', `${lit('@a')},${x}`)), 'without', lit('@b')),
        'overlay', `${xr},${call(I, 'record', `${x},${one}`)}`)],
      ['a record of literal and computed entries: a call of `record`',
        '{ a: 1, b: (x) }',
        call(I, 'record', `${lit('@a')},${one},${lit('@b')},${x}`)],
      ['a record with literal stretches and an optional entry: one call of '
        + '`overlay`',
      '{ a: 1, (@b): 2, ...x, c: ?x, d: 3 }',
      call(lit('{}'), 'overlay', `${lit('{a:1,b:2}')},${xr},`
        + applied(lit('{}'), 'with', call(lit('[]'), 'concat',
          `${lit('[@c]')},${optBlock}`))
        + `,${lit('{d:3}')}`)],
      ['a record beginning with a spread', '{ ...x, a: delete }',
        call(call(lit('{}'), 'overlay', xr), 'without', lit('@a'))],
      ['a record of computed pairs only: a call of `record`', '{ (x): (x) }',
        call(I, 'record', `${x},${x}`)],
      ['a record whose expressions are all literals: a literal',
        '{ a: (1), b: { c: (2) } }',
        lit('{a:1,b:{c:2}}')],
      ['a pickle with an expression in it: a call of `pickleFrom`',
        '#"t" (x)',
        call(I, 'pickleFrom', `${lit('@t')},${x}`)],
      ['a `void` wrangler', 'x ?? 1',
        `#${T}.VoidWrangler@1{operands:[${x},${one}]}`],
      ['a prefix operator', '!x', call(x, '"op !"', '')],
      ['a comparison operator', 'x == 1', call(I, '"infix =="', `${x},${one}`)]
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
    const getter = /** @type {Message} */ (
      Call.of(ref, 'get length', []).message);
    const method = /** @type {Message} */ (Call.of(ref, 'op !', []).message);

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

      // A call form's `Message` node has no text of its own.
      if ((node.kind !== 'message') || (node.span !== null)) {
        visit(node);
      }

      const keys = (node.kind === 'call')
        ? ['target', 'message']
        : ['vars', 'funcs', 'statements', 'result', 'expr', 'args',
          'operands'];

      for (const key of keys) {
        walk(node[key], visit);
      }
    };

    test.each([
      ['it.f(1, (it), ...it[2])', [
        'block: it.f(1, (it), ...it[2])', 'call: it.f(1, (it), ...it[2])',
        'varRef: it',
        // Its message, made as it runs by the intrinsic `message`, with no
        // text of its own.
        'call', 'intrinsics', 'literal',
        'call: (1, (it), ...it[2])', 'literal', 'call: 1, (it)',
        'intrinsics', 'literal: 1', 'varRef: it',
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
        'literal', 'call: 1, (it)', 'intrinsics', 'literal: 1', 'varRef: it',
        'literal: hole * 2', 'call: { a: delete, b: it.c }', 'intrinsics',
        'call: { a: delete, b: it.c }', 'call: a: delete', 'literal',
        'literal: a', 'call: b: it.c', 'intrinsics', 'literal: b',
        'call: it.c', 'varRef: it',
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
        'intrinsics', 'literal: [1, 2]',
        'call: #"t" ([3, (it)])', 'intrinsics', 'literal: "t"',
        'call: [3, (it)]', 'intrinsics', 'literal: 3', 'varRef: it',
        'call: { a: [4], b: (it) }', 'intrinsics', 'literal: a',
        'literal: [4]', 'literal: b', 'varRef: it',
        'literal: #"u" (5)'
      ]],
      ['[hole, hole * 3, (it), hole, hole * (it)]', [
        'block: [hole, hole * 3, (it), hole, hole * (it)]',
        'call: [hole, hole * 3, (it), hole, hole * (it)]',
        'literal', 'literal: hole, hole * 3', 'call: (it)', 'intrinsics',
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

    test('make a stretch of runs of holes counted by a number a literal', () => {
      const program = FlanParser.parseBlock('[hole, hole * 2, (it)]', 'p');
      const call    = /** @type {*} */ (program.statements[0]);

      // `[].concat([hole * 3], intrinsics.array(it))`.
      expect(call.kind).toBe('call');
      expect(call.name).toBe('concat');
      expect(call.args.length).toBe(2);
      expect(call.args[0].kind).toBe('literal');
      expect(call.args[0].value).toStrictEqual(
        Fval1Parser.parseOne('[hole * 3]'));
      expect(call.args[0].span).toStrictEqual({ start: 1, length: 14 });
      expect(call.args[1].name).toBe('array');
    });

    test('make a run of holes counted by an expression a call of `emptyArray`', () => {
      const program = FlanParser.parseBlock('[1, hole * (it)]', 'p');
      const call    = /** @type {*} */ (program.statements[0]);
      const run     = call.args[1];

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
