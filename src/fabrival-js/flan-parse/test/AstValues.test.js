import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FabricInstance, FabricRecord } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';
import {
  FlanAst, Literal, Program, Variable, VoidEntry
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/**
 * Writes a node in compact FVAL1.
 *
 * @param {FabricInstance} node The node.
 * @returns {string} The text.
 */
const fval1 = (node) =>
  Fval1Stringifier.stringify(node, Fval1Stringifier.COMPACT);

/** @type {string} The tag namespace, for short. */
const T = 'core.flan.ast';

describe('Flan AST nodes as values', () => {
  describe('each type is an instance with its tag and payload', () => {
    const x  = `#${T}.Variable@1{name:"x"}`;
    const ex = `#${T}.Expression@1{accesses:[],primary:${x}}`;

    test.each([
      ['a variable', 'x', ex],
      ['a literal', '1',
        `#${T}.Expression@1{accesses:[],primary:#${T}.Literal@1{value:1}}`],
      ['a getter call', 'x.a',
        `#${T}.Expression@1{accesses:[#${T}.Access@1{form:@getter,name:"a"}],`
        + `primary:${x}}`],
      ['a bracket form', 'x[0]',
        `#${T}.Expression@1{accesses:[#${T}.Access@1{args:[`
        + `#${T}.Literal@1{value:0}],form:@bracket}],primary:${x}}`],
      ['a call', 'x(1)',
        `#${T}.Expression@1{accesses:[#${T}.Access@1{args:[`
        + `#${T}.Literal@1{value:1}],form:@call}],primary:${x}}`],
      ['a method call with a spread', 'x.f(1, ...x)',
        `#${T}.Expression@1{accesses:[#${T}.Access@1{args:[`
        + `#${T}.Literal@1{value:1},#${T}.Spread@1{expression:${ex},`
        + `position:@argument}],form:@method,name:"f"}],primary:${x}}`],
      ['an array construction, with a run of holes', '[1, (x), void * 2]',
        `#${T}.Expression@1{accesses:[],primary:#${T}.Construction@1{parts:[`
        + `#${T}.Literal@1{value:1},#${T}.Part@1{expression:${ex},`
        + 'position:@element},2],type:@array}}'],
      ['a record construction', '{ a: (x), b: void, ...x, (x): 1 }',
        `#${T}.Expression@1{accesses:[],primary:#${T}.Construction@1{parts:[`
        + `["a",#${T}.Part@1{expression:${ex},position:@recordValue}],`
        + `["b",#${T}.VoidEntry@1{}],`
        + `#${T}.Spread@1{expression:${ex},position:@record},`
        + `[#${T}.Part@1{expression:${ex},position:@recordKey},`
        + `#${T}.Literal@1{value:1}]],type:@record}}`],
      ['an instance construction', '#"t" (x)',
        `#${T}.Expression@1{accesses:[],primary:#${T}.Construction@1{parts:[`
        + `#${T}.Literal@1{value:@t},#${T}.Part@1{expression:${ex},`
        + 'position:@instancePayload}],type:@instance}}'],
      ['a `void` wrangler', 'x ?? 1',
        `#${T}.Expression@1{accesses:[],primary:#${T}.VoidWrangler@1{`
        + `operands:[${ex},#${T}.Expression@1{accesses:[],`
        + `primary:#${T}.Literal@1{value:1}}]}}`],
      ['a prefix operator', '!x',
        `#${T}.Expression@1{accesses:[],primary:#${T}.Expression@1{`
        + `accesses:[#${T}.Access@1{args:[],form:@method,name:"op !"}],`
        + `primary:${x}}}`],
      ['a comparison operator', 'x == 1',
        `#${T}.Expression@1{accesses:[#${T}.Access@1{args:[`
        + `#${T}.Part@1{expression:${ex},position:@callArgument},`
        + `#${T}.Literal@1{value:1}],form:@call}],`
        + `primary:#${T}.Variable@1{name:"op =="}}`]
    ])('%s', (name_unused, source, expected) => {
      const node = FlanParser.parseExpression(source);

      expect(node).toBeInstanceOf(FabricInstance);
      expect(fval1(node)).toBe(expected);
    });

    test('a program with a declaration', () => {
      const program = FlanParser.parseProgram('const a = 1; a');

      expect(fval1(program)).toBe(`#${T}.Program@1{statements:[`
        + `#${T}.Declaration@1{expression:#${T}.Expression@1{accesses:[],`
        + `primary:#${T}.Literal@1{value:1}},name:"a"},`
        + `#${T}.Expression@1{accesses:[],`
        + `primary:#${T}.Variable@1{name:"a"}}]}`);
    });
  });

  test('round-trips through FVAL1 to an equal value', () => {
    for (const source of [
      'const a = [1, (it), void * 2, { b: void, ...it }]; a.f(...it)[0]',
      'it ?? 1 ?? -it.x; !it == #"t" (it); it(1, it.g)',
      '#ident("a b").c; "😀".length'
    ]) {
      const program = FlanParser.parseProgram(source, 'some/path');
      const text    = Fval1Stringifier.stringify(program);
      const back    = Fval1Parser.parseOne(text);

      expect(back).not.toBeInstanceOf(Program);
      expect(back.equals(program)).toBe(true);
      expect(program.equals(back)).toBe(true);
      expect(Fval1Stringifier.stringify(back)).toBe(text);
    }
  });

  test('is equal to a plain instance with its tag and payload', () => {
    const node  = Variable.of('x');
    const plain = new FabricInstance(Variable.TAG, node.payload);

    expect(node.tag.string).toBe(`${T}.Variable@1`);
    expect(node.equals(plain)).toBe(true);
    expect(plain.equals(node)).toBe(true);
    expect(node.equals(Variable.of('y'))).toBe(false);
    expect(node.equals(Variable.of('x', { path: 'p', start: 0, length: 1 })))
      .toBe(false);
  });

  test('holds a literal\'s value as it is, a node included', () => {
    const inner   = Variable.of('x');
    const literal = Literal.of(inner);

    expect(literal.value).toBe(inner);
    expect(fval1(literal))
      .toBe(`#${T}.Literal@1{value:#${T}.Variable@1{name:"x"}}`);

    const back = /** @type {FabricInstance} */ (Fval1Parser.parseOne(
      Fval1Stringifier.stringify(literal)));
    const value = /** @type {FabricRecord} */ (back.payload).getElseNull('value');

    expect(back.equals(literal)).toBe(true);
    expect(value?.equals(inner)).toBe(true);
  });

  test('has a `void` entry with no span which is the same every time', () => {
    const span = { path: 'p', start: 3, length: 4 };

    expect(VoidEntry.of()).toBe(VoidEntry.of());
    expect(VoidEntry.of().span).toBe(null);
    expect(VoidEntry.of(span)).not.toBe(VoidEntry.of(span));
    expect(VoidEntry.of(span).span).toStrictEqual(span);
    expect(fval1(VoidEntry.of(span)))
      .toBe(`#${T}.VoidEntry@1{span:{length:4,path:"p",start:3}}`);
  });

  test('checks a span', () => {
    for (const span of [
      { path: 1, start: 0, length: 0 },
      { path: 'p', start: -1, length: 0 },
      { path: 'p', start: 0, length: 1.5 },
      { path: 'p', start: 0 },
      'p:0:1'
    ]) {
      expect(() => Variable.of('x', /** @type {*} */ (span)))
        .toThrow(FabrivalArgumentError);
    }

    const span = Variable.of('x', { path: 'p', start: 2, length: 1 }).span;

    expect(span).toStrictEqual({ path: 'p', start: 2, length: 1 });
    expect(Object.isFrozen(span)).toBe(true);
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

      for (const key of ['statements', 'expression', 'primary', 'accesses',
        'parts', 'operands']) {
        walk(node[key], visit);
      }

      if ((node.kind === 'access') && (node.form !== 'getter')) {
        walk(node.args, visit);
      }
    };

    test.each([
      ['it.f(1, (it), ...it[2])', [
        'program: it.f(1, (it), ...it[2])',
        'expression: it.f(1, (it), ...it[2])', 'variable: it',
        'access: .f(1, (it), ...it[2])', 'literal: 1', 'part: (it)',
        'expression: it', 'variable: it', 'spread: ...it[2]',
        'expression: it[2]', 'variable: it', 'access: [2]', 'literal: 2'
      ]],
      ['const x = [1, (it), void * 2, { a: void, b: it.c }]; x.length', [
        'program: const x = [1, (it), void * 2, { a: void, b: it.c }]; '
          + 'x.length',
        'declaration: const x = [1, (it), void * 2, { a: void, b: it.c }]',
        'expression: [1, (it), void * 2, { a: void, b: it.c }]',
        'construction: [1, (it), void * 2, { a: void, b: it.c }]',
        'literal', 'part: (it)', 'expression: it', 'variable: it',
        'construction', 'voidEntry', 'part: it.c', 'expression: it.c',
        'variable: it', 'access: .c', 'expression: x.length', 'variable: x',
        'access: .length'
      ]],
      ['it[0] ?? 5 ?? it.q', [
        'program: it[0] ?? 5 ?? it.q', 'expression: it[0] ?? 5 ?? it.q',
        'voidWrangler: it[0] ?? 5 ?? it.q', 'expression: it[0]',
        'variable: it', 'access: [0]', 'literal: 0', 'expression: 5',
        'literal: 5', 'expression: it.q', 'variable: it', 'access: .q'
      ]],
      ['!it; 1 ==  it', [
        'program: !it; 1 ==  it', 'expression: !it', 'expression: !it',
        'variable: it', 'access: !it', 'expression: 1 ==  it', 'variable: ==',
        'access: ==  it', 'literal: 1', 'part: it', 'expression: it',
        'variable: it'
      ]],
      ['it.f(\n  1,\n  it.g\n)', [
        'program: it.f(\n  1,\n  it.g\n)', 'expression: it.f(\n  1,\n  it.g\n)',
        'variable: it', 'access: .f(\n  1,\n  it.g\n)', 'literal: 1',
        'part: it.g', 'expression: it.g', 'variable: it', 'access: .g'
      ]]
    ])('give each node of `%s` the text it is parsed from', (source, expected) => {
      const program = FlanParser.parseProgram(source, 'the/path');
      const got     = [];

      walk(program, (node) => {
        const { kind, span } = node;

        if (span === null) {
          got.push(kind);
        } else {
          expect(span.path).toBe('the/path');
          got.push(`${kind}: ${textOf(source, span)}`);
        }
      });

      expect(got).toStrictEqual(expected);
    });

    test('stand in for source text, which no node keeps', () => {
      const program = FlanParser.parseProgram(
        'const a = it.f(it[0], ...it); [(a)] ?? a', 'p');
      const [decl, expr]   = /** @type {*} */ (program.statements);
      const [method]       = decl.expression.accesses;
      const [part, spread] = method.args;
      const wrangler       = expr.primary;

      expect('text' in decl).toBe(false);
      expect('text' in method).toBe(false);
      expect('text' in part).toBe(false);
      expect('text' in spread).toBe(false);
      expect('text' in wrangler).toBe(false);
      expect('texts' in wrangler).toBe(false);
    });

    test('count code points, from the start of the source', () => {
      const program    = FlanParser.parseProgram('"😀😀".x', 'p');
      const expression = program.statements[0];
      const [access]   = /** @type {*} */ (expression).accesses;

      expect(program.span).toStrictEqual({ path: 'p', start: 0, length: 6 });
      expect(access.span).toStrictEqual({ path: 'p', start: 4, length: 2 });
    });

    test('come from a source given in chunks as from the whole text', () => {
      const text   = 'it.a("😀", it[0]) ?? [1, (it.b)]';
      const whole  = FlanParser.parseProgram(text, 'p');
      const chunks = FlanParser.parseProgram(
        ['it.a("', '😀', '", it[0]', ') ?? [1, (it', '.b)]'][Symbol.iterator](),
        'p');

      expect(chunks.equals(whole)).toBe(true);
    });

    test('are absent from a parse with no path', () => {
      const program = FlanParser.parseProgram('it.a; it[0] ?? 1');

      walk(program, (node) => {
        expect(node.span).toBe(null);
      });
    });

    test('are what `FlanAst.withoutSpans()` drops', () => {
      const source  = 'const a = [1, (it), { b: void }]; a.f(...it) ?? -a[0]';
      const program = FlanParser.parseProgram(source, 'p');
      const bare    = FlanAst.withoutSpans(program);

      expect(bare.equals(program)).toBe(false);
      expect(bare.equals(FlanParser.parseProgram(source))).toBe(true);
      expect(fval1(bare)).not.toContain('span');
      expect(bare.statements[0].kind).toBe(program.statements[0].kind);
    });
  });
});
