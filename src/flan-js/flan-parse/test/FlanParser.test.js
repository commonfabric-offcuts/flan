import { Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricInt, FabricPickle, FabricRecord, FabricString
} from '@this/data-model';
import { FlanArgError, FlanSyntaxError } from '@this/error';
import {
  Call, FlanAst, FreeVariables, Function as FunctionNode, Intrinsics, Literal,
  Message, Program, VarDef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { StringUtil } from '@this/util';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

describe('a `quant` or a `#hash[...]` with expressions', () => {
  test.each`
    text                         | value
    ${'#quant[m: 1]'}            | ${'#quant[m:1]'}
    ${'#quant[m: ((-1.5))]'}     | ${'#quant[m:-1.5]'}
    ${'#quant [ m : nan ]'}      | ${'#quant[m:nan]'}
    ${'#hash[fid1: #0x[0102]]'}  | ${'#base64[fid1:AQI]'}
    ${'#hash ["m": (#0x[])]'}    | ${'#base64[m:]'}
  `('is a literal if its parts are: $text', ({ text, value }) => {
    const node = FlanParser.parseExpression(text);

    expect(node.kind).toBe('literal');
    expect(Fval1Stringifier.stringify(
      /** @type {*} */ (node).value, Fval1Stringifier.COMPACT)).toBe(value);
    expect(node.span).toStrictEqual({ start: 0, length: text.length });
  });

  test.each`
    text                         | name           | spans
    ${'#quant[(@m): 1]'}         | ${'quantFrom'} | ${[[8, 2], [13, 1]]}
    ${'#quant[m: 1 + 2]'}        | ${'quantFrom'} | ${[[7, 1], [10, 5]]}
    ${'#quant["a b" : "1"]'}     | ${'quantFrom'} | ${[[7, 5], [15, 3]]}
    ${'#hash[(@m): #0x[]]'}      | ${'hashFrom'}  | ${[[7, 2], [12, 5]]}
    ${'#hash[ a.b: (x) ]'}       | ${'hashFrom'}  | ${[[7, 3], [13, 1]]}
    ${'#hash[a: 1]'}             | ${'hashFrom'}  | ${[[6, 1], [9, 1]]}
  `('is a call otherwise: $text', ({ text, name, spans }) => {
    const node = /** @type {*} */ (FlanParser.parseExpression(text));

    expect([node.kind, node.target.kind, node.name])
      .toStrictEqual(['call', 'intrinsics', name]);
    expect(node.span).toStrictEqual({ start: 0, length: text.length });
    expect(node.args.map((/** @type {*} */ a) => [a.span.start, a.span.length]))
      .toStrictEqual(spans);
  });
});

describe('assignments in a class\'s body', () => {
  test.each`
    text
    ${'class A { public m() { x = 1 }; let x = 0; public g() => x }'}
    ${'class A { public m(v) { x = ?v }; let ?x; public g() => x ?? 1 }'}
    ${'class A { public m() { x += 1 }; let x = 0 }'}
    ${'class A { constructor() { x = 1 }; const x; public g() => x }'}
    ${'class A { static { x = 1 }; static const x; static public g() => x }'}
    ${'class A { static public m() { x = 1 }; static let x = 0; static public g() => x }'}
    ${'fn () { const x = 9; class A { public m() { x = 1 }; let x = 0; public g() => x }; => [A, x] }'}
    ${'class A { public m() => fn () { x = 1 }; let x = 0; public g() => x }'}
    ${'class A { class B { public m() { x = 1 } }; let x = 0; public g() => [x, B] }'}
    ${'class A { class B { public m() { x = 1 }; let x = 0; public g() => x }; public g() => B }'}
    ${'fn () { let x = 0; class A { public m() { x = 1 } }; => [A, x] }'}
  `('may be of a variable declared after them: $text', ({ text }) => {
    expect(() => FlanParser.parseBlock(`f(${text})`)).not.toThrow();
  });

  test.each`
    text                                                             | message
    ${'class A { public m() { x = 1 } }'}                            | ${'1:24: Cannot assign to undeclared variable `x`.'}
    ${'class A { public m() { x = 1 } }; let x = 0'}                 | ${'1:24: Cannot assign to undeclared variable `x`.'}
    ${'class A { class B { public m() { x = 1 } } }; let x = 0'}     | ${'1:34: Cannot assign to undeclared variable `x`.'}
    ${'class A { public m() { x = 1; let x = 0 } }'}                 | ${'1:24: Cannot assign to undeclared variable `x`.'}
    ${'class A { public m() { fn g() { x = 1 }; let x = 0 } }'}      | ${'1:33: Cannot assign to undeclared variable `x`.'}
    ${'fn f() { class A { public m() { x = 1 } }; let x = 0 }'}      | ${'1:33: Cannot assign to undeclared variable `x`.'}
    ${'const x = 0; class A { public m() { x = 1 } }'}               | ${'1:37: Cannot bind `const x`.'}
    ${'let x = 0; class A { public m() { x = 1 }; fn x() => 1 }'}    | ${'1:35: Cannot bind function `x`.'}
    ${'let ?x; class A { public m() { x = ?void }; let x = 0 }'}     | ${'1:36: Cannot assign with `?` to `x`'}
    ${'let x = 0; class A { public m() { x = ?void }; let y = 0 }'}  | ${'1:39: Cannot assign with `?` to `x`'}
    ${'class A { public m() { x = 1; y = 2 }; const y = 0 }'}        | ${'1:24: Cannot assign to undeclared variable `x`.'}
    ${'class A { public m() { x = 1 }; const x = 0 }'}               | ${'1:24: Cannot assign to instance variable `x` outside the constructor.'}
    ${'class A { public m() { A = 1 } }'}                            | ${'1:24: Cannot bind class `A`.'}
    ${'class A { public m() { this = 1; y = 2 } }'}                   | ${'1:24: Cannot assign to undeclared variable `this`.'}
    ${'class A { public m() { this = 1 } }; +* 1'}                   | ${'1:24: Cannot assign to undeclared variable `this`.'}
    ${'class A { public m(x) { x = 1 }; let x = 0 }'}                | ${'1:25: Cannot bind argument `x`.'}
  `('refuses another\'s: $text', ({ text, message }) => {
    expect(() => FlanParser.parseBlock(text)).toThrow(message);
  });
});

describe('the rules of a class which its text breaks', () => {
  test.each`
    text                                                    | message
    ${'class A { constructor(x) {}; const x; const y = x }'} | ${'1:49: Cannot use instance variable `x` in an initializer'}
    ${'class A { constructor(z) {}; const y = z }'}         | ${'1:40: Cannot use `z` in an instance variable\'s initializer'}
    ${'class A { constructor(?x) {}; const x }'}            | ${'1:23: Cannot bind instance variable `x` to an optional argument'}
    ${'class A { constructor(x) {}; let x = 1 }'}           | ${'1:30: Cannot assign instance variable `x` twice.'}
    ${'class A { constructor(unused x) {}; unused const x }'} | ${'1:30: Cannot mark `x` unused: it is used.'}
  `('come after any other syntax error: $text', ({ text, message }) => {
    expect(() => FlanParser.parseBlock(`f(\n${text})`))
      .toThrow(message.replace(/^1:/, '2:'));
    expect(() => FlanParser.parseBlock(`f(${text}); 1 +* 2`))
      .toThrow('Unexpected token `*`');
    expect(() => FlanParser.parseBlock(
      `f(${text}); while (f()) { f(fn () { break }) }`))
      .toThrow('Cannot use `break` here');
  });
});

describe('a source which throws', () => {
  // With something of each kind that the parser looks ahead in.
  const TEXT = [
    '---',
    'Adds.',
    '',
    '* args:',
    '  * x: What to add.',
    '  * y: What else.',
    '---',
    'fn add(x, ?y) => x + (y ?? 1)',
    '',
    'const text = """',
    '  a \\u{41}',
    '  """',
    'const both = `${text}: $b, ${[1], array: { sep: "" }}`',
    'let n = { a: 1, text: (2) }',
    'n = (if (true) { #oth@1(1) } else { [(try { => add(1) } catch { => 2 })] })',
    '',
    '// The result.',
    '=> [add(3, 4), both, n]',
    ''
  ].join('\n');

  test('gives its error, wherever in the text it comes', () => {
    expect(FlanParser.parseProgram(TEXT)).toBeInstanceOf(Program);

    for (let at = 0; at <= TEXT.length; at++) {
      const error  = FlanSyntaxError.invalidUtf8(at,
        { path: null, line: 1, column: 1 });
      const source = (function* () {
        yield* chunkySource(TEXT.slice(0, at));
        throw error;
      })();

      let thrown = null;

      try {
        FlanParser.parseProgram(source);
      } catch (e) {
        thrown = e;
      }

      expect([at, thrown]).toStrictEqual([at, error]);
    }
  });
});

describe('FlanParser', () => {
  test('is frozen, with only static members', () => {
    expect(Object.isFrozen(FlanParser)).toBe(true);
    expect(Object.getOwnPropertyNames(FlanParser.prototype))
      .toStrictEqual(['constructor']);
  });

  describe('parseExpression()', () => {
    test('parses one expression', () => {
      const expression = FlanParser.parseExpression('x.length');

      expect(expression).toBeInstanceOf(Call);
      expect(/** @type {Call} */ (expression).name).toBe('get length');
      expect(FreeVariables.of(expression)).toStrictEqual(['x']);
    });

    test('reads a line break as whitespace', () => {
      const expression = FlanParser.parseExpression('x\n.length');

      expect(/** @type {Call} */ (expression).name).toBe('get length');
    });

    test('rejects a `const` declaration', () => {
      expect(() => FlanParser.parseExpression('const a = 1'))
        .toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseExpression('const a = 1'))
        .toThrow('1:1: Cannot use `const` except to begin a statement.');
    });

    test('rejects a list of statements', () => {
      expect(() => FlanParser.parseExpression('1; 2'))
        .toThrow(FlanSyntaxError);
    });

    test('locates an error in the given path', () => {
      expect(() => FlanParser.parseExpression('[1,', 'some/file'))
        .toThrow(/^some\/file:1:4: /);
      expect(() => FlanParser.parseExpression('[1,'))
        .toThrow(/^1:4: /);
    });

    test('parses a message of a shape known as written as a `Message`, never a literal', () => {
      const node = /** @type {Message} */ (
        FlanParser.parseExpression('#.m(1, k: x)'));

      expect(node).toBeInstanceOf(Message);
      expect(node.name).toBe('m');
      expect(node.span).toStrictEqual({ start: 0, length: 12 });
      expect(node.args).toHaveLength(1);
      expect(node.args[0]).toBeInstanceOf(Literal);
      expect(node.keywords).toHaveLength(2);
      expect(FreeVariables.of(node)).toStrictEqual(['x']);

      const bare = /** @type {Message} */ (
        FlanParser.parseExpression('#.m()'));

      expect(bare).toBeInstanceOf(Message);
      expect(bare.args).toHaveLength(0);
    });

    test('parses a message of another shape as a call of the intrinsic `message`', () => {
      const node = /** @type {Call} */ (
        FlanParser.parseExpression('#.m(...xs)'));

      expect(node).toBeInstanceOf(Call);
      expect(node.target).toBeInstanceOf(Intrinsics);
      expect(node.name).toBe('message');
      expect(/** @type {*} */ (node.args)[0].value.string).toBe('m');
    });

    test('parses the application of a message as a call, the same as the call form', () => {
      const applied = FlanAst.withoutSpans(
        FlanParser.parseExpression('t(*#.m(1, k: x))'));
      const called  = FlanAst.withoutSpans(
        FlanParser.parseExpression('t.m(1, k: x)'));
      const other   = /** @type {Call} */ (
        FlanParser.parseExpression('t( * a ?? b).x'));
      const target  = /** @type {Call} */ (other.target);

      expect(applied.equals(called)).toBe(true);
      expect(other.name).toBe('get x');
      expect(target.message.kind).toBe('voidWrangler');
      expect(target.span).toEqual({ start: 0, length: 12 });
    });

    test.each`
      text                 | message
      ${'t(*m, 1)'}        | ${'Cannot use `*` except as the only argument of a call'}
      ${'t(1, *m)'}        | ${'Cannot use `*` except as the only argument of a call'}
      ${'t(k: 1, *m)'}     | ${'Cannot use `*` except as the only argument of a call'}
      ${'new C(*m)'}       | ${'Cannot use `*` except as the only argument of a call'}
      ${'#.f(*m)'}         | ${'Cannot use `*` except as the only argument of a call'}
      ${'t.m(*m)'}         | ${'Cannot apply a message in a method call'}
      ${'t.*m'}            | ${'Unexpected token `*`'}
    `('rejects `*` in `$text`', ({ text, message }) => {
      expect(() => FlanParser.parseExpression(text)).toThrow(message);
    });

    test('parses a computed name, and a computed keyword', () => {
      const node = /** @type {Call} */ (
        FlanParser.parseExpression('#.(n)((k): 1)'));

      expect(node.name).toBe('message');
      expect(FreeVariables.of(node)).toStrictEqual(['n', 'k']);

      const call = /** @type {Call} */ (FlanParser.parseExpression('f((k): 1)'));

      expect(call.staticMessage).toBeNull();
      expect(FreeVariables.of(call)).toStrictEqual(['f', 'k']);
    });

    test('parses the same in small chunks as in one', () => {
      const text   = 'x[1].foo(2, "three")';
      const whole  = FlanParser.parseExpression(text);
      const chunky = FlanParser.parseExpression(chunkySource(text));

      expect(chunky.equals(whole)).toBe(true);
      expect(FreeVariables.of(chunky)).toStrictEqual(FreeVariables.of(whole));
    });
  });

  describe('parseTopLevelProgram()', () => {
    test('parses a program, declarations included, to a function', () => {
      const parsed  = FlanParser.parseTopLevelProgram('const a = 1; a\nx');
      const program = /** @type {FunctionNode} */ (parsed.body);
      const body    = /** @type {*} */ (program.expr);

      expect(parsed).toBeInstanceOf(Program);
      expect(program).toBeInstanceOf(FunctionNode);
      expect(program.args.map((a) => a.name))
        .toStrictEqual([FunctionNode.EMIT_NAME]);
      expect(body.vars).toHaveLength(1);
      expect(body.vars[0]).toBeInstanceOf(VarDef);
      expect(body.statements).toHaveLength(2);
      expect(body.statements[0]).toBeInstanceOf(Call);
      expect(FreeVariables.of(parsed)).toStrictEqual(['x']);
    });

    test('binds the item, if it is given a name for it', () => {
      const program = FlanParser.parseTopLevelProgram('it.length', null, 'it');

      expect(/** @type {FunctionNode} */ (program.body).args
        .map((a) => a.name))
        .toStrictEqual([FunctionNode.EMIT_NAME, 'it']);
      expect(FreeVariables.of(program)).toStrictEqual([]);
      expect(FreeVariables.of(FlanParser.parseTopLevelProgram('it.length')))
        .toStrictEqual(['it']);
    });

    test('binds `exit`, from the intrinsics, where it is used and not bound',
      () => {
        /**
         * Gets the declarations at the top of a parsed program's body.
         *
         * @param {string} text The program's text.
         * @returns {Array<VarDef>} The declarations.
         */
        const varsOf = (text) => /** @type {*} */ (/** @type {FunctionNode} */
          (FlanParser.parseTopLevelProgram(text).body).expr).vars;
        const used   = FlanParser.parseTopLevelProgram('exit.break(1)');
        const [exit] = varsOf('exit.break(1)');
        const target = /** @type {Call} */ (exit.expr);

        expect(exit).toBeInstanceOf(VarDef);
        expect(exit.name).toBe('exit');
        expect(exit.span).toBeNull();
        expect(target).toBeInstanceOf(Call);
        expect(target.name).toBe('get exit');
        expect(/** @type {*} */ (target.target).name).toBe('intrinsics');
        expect(FreeVariables.of(used)).toStrictEqual([]);
        // `intrinsics` is the universal prelude's, no import.
        expect(used.imports).toStrictEqual([]);

        // Not where it is unused, declared, or imported.
        expect(varsOf('1')).toStrictEqual([]);
        expect(varsOf('const exit = 1; exit')).toHaveLength(1);
        expect(varsOf('import { x: exit } from cap:; exit')).toStrictEqual([]);
      });

    test.each`
      text                                              | inside
      ${'const f = exit; const exit = 3; [f, exit]'}    | ${['f', 'exit']}
      ${'const f = exit; fn exit() => 1; [f, exit()]'}  | ${['f', 'exit']}
      ${'const f = exit; class exit { }; [f, exit]'}    | ${['f', 'exit']}
    `('binds `exit` around a block which declares it after a use: $text', ({ text, inside }) => {
      const { body } = FlanParser.parseTopLevelProgram(text);
      const outer    = /** @type {*} */ (body).expr;
      const [inner]  = outer.statements;

      expect(outer.vars.map((/** @type {*} */ v) => v.name))
        .toStrictEqual(['exit']);
      expect(outer.statements).toHaveLength(1);
      expect([...inner.vars, ...inner.funcs].map((d) => d.name))
        .toStrictEqual(inside);
      expect(inner.span).toStrictEqual(outer.span);
    });

    test('locates an error in the given path', () => {
      expect(() => FlanParser.parseTopLevelProgram('1;;', 'some/file'))
        .toThrow(/^some\/file:1:3: /);
      expect(() => FlanParser.parseTopLevelProgram('1;;'))
        .toThrow(/^1:3: /);
    });

    test.each([
      ['const x', 'constructor() { void; const x = 1 }', 'const '],
      ['const x', 'constructor() { void; let /* x */ ?x }', 'let /* x */ ?'],
      ['const x', 'constructor() { fn x() => 1 }', 'fn '],
      ['const x', 'constructor() { final class x {} }', 'final class '],
      ['const x', 'constructor() { const #ident("x") = 1 }', 'const '],
      ['class x {}', 'constructor(a, x) {}', 'constructor(a, '],
      ['class x {}', 'constructor(a, ?x) {}', 'constructor(a, ?'],
      ['class x {}', 'constructor(k: ?x) {}', 'constructor(k: ?'],
      ['class x {}', 'constructor(:x) {}', 'constructor(:'],
      ['class x {}', 'constructor(...x) {}', 'constructor(...'],
      ['class x {}', 'constructor(...: x) {}', 'constructor(...: '],
      ['static let x', 'static { "😀"; const x = 1 }', '"😀"; const ']
    ])('locates a name which a class with `%s` may not declare in `%s`',
      (member, code, before) => {
        const start  = `class C { ${member}; `;
        const text   = `${start}${code} }`;
        const at     = code.indexOf(before) + before.length;
        const column = [...`${start}${code.slice(0, at)}`].length + 1;

        expect(() => FlanParser.parseTopLevelProgram(text))
          .toThrow(new RegExp(`^1:${column}: Cannot declare \`x\` in `));
      });

    test('parses the same in small chunks as in one', () => {
      const text   = 'const a = [1, 2]\na.length; x';
      const whole  = FlanParser.parseTopLevelProgram(text);
      const chunky = FlanParser.parseTopLevelProgram(chunkySource(text));

      expect(chunky.equals(whole)).toBe(true);
      expect(FreeVariables.of(chunky)).toStrictEqual(FreeVariables.of(whole));
    });
  });

  describe('parseModule()', () => {
    test('gives the names written with `export`, in order', () => {
      const module = FlanParser.parseModule(
        'export fn f() :: Int => 1\nconst y = 2\nexport const X = y\n'
        + 'f()\nexport class C {}\n', 'm');

      expect(module).toBeInstanceOf(Program);
      expect(module.exports).toStrictEqual(['f', 'X', 'C']);
      expect(FlanParser.parseModule('unused const a = 1', 'm').exports)
        .toStrictEqual([]);
    });

    test('keeps an exported statement\'s doc comment', () => {
      const module = /** @type {*} */ (FlanParser.parseModule(
        '---\nThe answer.\n---\nexport fn f() => 42', 'm', { docs: true }));

      expect(module.body.funcs[0].doc).toBe('The answer.\n');
    });

    test.each`
      text                           | message
      ${'export let a = 1'}          | ${'Cannot export a `let`'}
      ${'export 1 + 2'}              | ${'Cannot export anything but'}
      ${'export fn () => 1'}         | ${'Cannot export anything but'}
      ${'{ export const a = 1 }'}    | ${'Cannot use `export` except at the top level of a module'}
      ${'fn f() { export fn g() => 1 }'} | ${'Cannot use `export` except at the top level of a module'}
      ${'export const a = 1\n=> a'} | ${'Cannot use a `=>` statement at a module\'s top level'}
      ${'import { tty } from core:\n'} | ${'m:1:1: Unused import `tty`'}
    `('rejects `$text`', ({ text, message }) => {
      expect(() => FlanParser.parseModule(text, 'm')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseModule(text, 'm')).toThrow(message);
    });

    test.each`
      text
      ${''}
      ${'// c\n'}
      ${'\n\n'}
    `('parses `$text`, with no statements, to a module which exports nothing', ({ text }) => {
      const module = /** @type {*} */ (FlanParser.parseModule(text, 'm'));

      expect(module).toBeInstanceOf(Program);
      expect(module.exports).toStrictEqual([]);
      expect(module.imports).toStrictEqual([]);
      expect(module.body.statements).toStrictEqual([]);
    });

    describe('with `builtIns`', () => {
      const parse = (text, builtIns) => /** @type {*} */ (
        FlanParser.parseModule(text, 'm', { builtIns }));

      test('lets the module declare the classes named', () => {
        const text = 'export class String extends Value {\n'
          + '  public f(unused x :: String) :: Int => 1\n}';

        expect(() => parse(text, [])).toThrow('Cannot declare `String` twice.');

        const module = parse(text, ['String']);

        // The other names are the prelude's as ever.
        expect(module.exports).toStrictEqual(['String']);
        expect(module.imports.map((i) => [i.source, i.bindings]))
          .toMatchObject([
            ['core:base', [{ name: 'Value' }, { name: 'Int' }]]
          ]);
      });

      test('lets the module declare `intrinsics`', () => {
        const text = 'export const intrinsics = 1';

        expect(() => parse(text, ['String']))
          .toThrow('Cannot declare `intrinsics` twice.');
        expect(parse(text, ['intrinsics']).exports)
          .toStrictEqual(['intrinsics']);
      });

      test('leaves a name which the module does not declare unbound', () => {
        expect(parse('export const x = String', ['String']).imports)
          .toStrictEqual([]);
        expect(() => parse('export const Int = 1', ['String']))
          .toThrow('Cannot declare `Int` twice.');
      });

      test.each`
        name                    | args
        ${'get class'}          | ${''}
        ${'hash'}               | ${'-'}
        ${'op :==:'}            | ${'-'}
        ${'op <=>'}             | ${'-'}
        ${'op as from'}         | ${'-'}
        ${'op instanceof from'} | ${'-'}
        ${'op new'}             | ${'...-'}
      `('lets just those classes define `$name`', ({ name, args }) => {
        const text = `export class Any { public "${name}"(${args}) => 1 }`;

        expect(() => parse(text, ['Any'])).not.toThrow();
        expect(() => parse(text.replace('Any', 'C'), ['Any']))
          .toThrow('Cannot define method');
      });

      test.each([[null], ['String'], [[1]]])('rejects `%j`', (arg) => {
        expect(() => parse('', arg)).toThrow(FlanArgError);
      });
    });

    test('`export` is a syntax error in any other parse', () => {
      for (const parse of [
        (/** @type {string} */ t) => FlanParser.parseProgram(t),
        (/** @type {string} */ t) => FlanParser.parseBlock(t),
        (/** @type {string} */ t) => FlanParser.parseTopLevelProgram(t),
        (/** @type {string} */ t) => FlanParser.parseEvalProgram(t)
      ]) {
        expect(() => parse('export const a = 1')).toThrow(
          'Cannot use `export` except at the top level of a module');
      }
    });
  });

  describe('a line which begins with a sign', () => {
    // Each has a `~` where one statement ends, and the next begins with a sign.
    // Each is read ahead of before it is parsed: for a conditional's `:`, for
    // what a `{` begins, for whether an array's item is an indexed entry, for
    // whether a `?` is a presence test, or for a function's name.
    test.each`
      source
      ${'x ? (fn () { a~-1 as Float }) : 5'}
      ${'x ? (fn () { a~+1 }) : 5'}
      ${'x ? (if (x) { a?~-1 as Float }) : 5'}
      ${'x ? [(while (x) { a~-1 as Float })] : 5'}
      ${'x ? (try { a() } catch { `${a}`~-1 as Float }) : 5'}
      ${'x ? (y ? (fn () { a~-1 as Float }) : 6) : 5'}
      ${'x ? ({ a~-1 as Float }) : 5'}
      ${'[1: x, 2: { a~-1 as Float }]'}
      ${'(fn f() { (a)~-1 as Float; => { a~-1 as Float } })'}
      ${'{ a~-1 as Float; => x ? (fn () { a~-1 as Float }) : 5 }'}
    `('begins a statement: $source', ({ source }) => {
      // The nodes keep what they hold private, so their text is compared.
      const parsed = (/** @type {string} */ separator) =>
        Fval1Stringifier.stringify(
          FlanParser.parseEvalProgram(source.replaceAll('~', separator)));

      expect(parsed('\n')).toBe(parsed(';'));
    });
  });

  describe('a template', () => {
    /**
     * Parses an expression which is a template, checking that it is a call
     * of the intrinsics object's `interpolate`.
     *
     * @param {string} text The expression.
     * @returns {Call} The call.
     */
    const callOf = (text) => {
      const expression = FlanParser.parseExpression(text);

      expect(expression).toBeInstanceOf(Call);

      const call = /** @type {Call} */ (expression);

      expect(call.target).toBeInstanceOf(Intrinsics);
      expect(call.name).toBe(Intrinsics.INTERPOLATE_METHOD);

      return call;
    };

    test('parses to a call of `interpolate` with its pieces', () => {
      const call   = callOf('`a${x}b${y}c`');
      const pieces = /** @type {*} */ (call.args)[0].value;

      expect(call.args).toHaveLength(3);
      expect(/** @type {*} */ (pieces).equals(new FabricArray(
        ['a', 'b', 'c'].map((s) => new FabricString(s))))).toBe(true);
      expect(FreeVariables.of(call)).toStrictEqual(['x', 'y']);
      expect(call.span).toStrictEqual({ start: 0, length: 13 });
    });

    test('parses the empty template, and one of no holes', () => {
      expect(callOf('``').args).toHaveLength(1);
      expect(callOf('`abc`').args).toHaveLength(1);
    });

    test('gives each hole the span of its marker through its `}`', () => {
      const call = callOf('`a $quote{x, minWidth: 2} b`');

      expect(/** @type {*} */ (call.args)[1].span)
        .toStrictEqual({ start: 3, length: 22 });
    });

    test('parses a hole\'s keywords in every form', () => {
      expect(FreeVariables.of(callOf('`${x, :k, m: ?n, ...: r}`')))
        .toStrictEqual(['x', 'k', 'n', 'r']);
    });

    test('nests a block for a declaration after a statement as the text is', () => {
      const withResult = /** @type {*} */ (FlanParser.parseBlock(
        'f(); const a = 1; => a', 'f'));
      const marked     = /** @type {*} */ (FlanParser.parseBlock(
        'f(); const a = 1; => ?a', 'f'));
      const without    = /** @type {*} */ (FlanParser.parseBlock(
        'f(); const a = 1; g(a)', 'f'));

      expect(withResult.result.vars[0].name).toBe('a');
      expect(withResult.resultOpt).toBe(false);
      expect(marked.resultOpt).toBe(true);
      expect(marked.result.resultOpt).toBe(true);
      expect(without.result).toBeNull();
      expect(without.resultOpt).toBe(false);
      expect(without.statements.length).toBe(2);
      expect(without.statements[1].vars[0].name).toBe('a');
      expect(without.statements[1].result).toBeNull();
    });

    test('parses nested templates and lines in a hole', () => {
      expect(FreeVariables.of(callOf('`${`${x\n+\ny}`}`')))
        .toStrictEqual(['x', 'y']);
    });

    test('keeps line mode as it was, after a hole', () => {
      const program = FlanParser.parseTopLevelProgram(
        '`${`${1}`\n.length}`\n(`${2}`\n.length)\n`a`');
      const body    = /** @type {*} */ (program.body).expr;

      expect(body.statements).toHaveLength(3);
      expect(/** @type {Call} */
        (FlanParser.parseExpression('`${1}`\n.length')).name)
        .toBe('get length');
    });

    test('parses the same in small chunks as in one', () => {
      const text   = '```\n  a ${`b${c}`}\n  d $$\n  -```';
      const whole  = FlanParser.parseExpression(text);
      const chunky = FlanParser.parseExpression(chunkySource(text));

      expect(chunky.equals(whole)).toBe(true);
    });

    test('takes a declared hole marker\'s holes, and its other `$` as text', () => {
      const call   = callOf('````$$\n  ${a} $$${b} $$q{c} $$\n  -````');
      const pieces = /** @type {*} */ (call.args)[0].value;

      expect(/** @type {*} */ (pieces).equals(new FabricArray(
        ['${a} $', ' ', ' $$'].map((s) => new FabricString(s))))).toBe(true);
      expect(FreeVariables.of(call)).toStrictEqual(['b', 'c']);
    });

    test('rejects a hole with no value, two, or a spread', () => {
      expect(() => FlanParser.parseExpression('`${}`'))
        .toThrow('1:2: A template hole must begin with its value.');
      expect(() => FlanParser.parseExpression('`${k: 1}`'))
        .toThrow('1:2: A template hole must begin with its value.');
      expect(() => FlanParser.parseExpression('`${1, 2}`'))
        .toThrow('1:2: A template hole holds one value, then any keyword'
          + ' arguments.');
      expect(() => FlanParser.parseExpression('`${...x}`'))
        .toThrow('1:4: Cannot use a spread as a template hole\'s value.');
    });

    test('is not a record key or a symbol\'s string', () => {
      expect(() => FlanParser.parseExpression('{ `a`: 1 }'))
        .toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseExpression('@`a`'))
        .toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseExpression('x.`a`()'))
        .toThrow(FlanSyntaxError);
    });
  });

  describe('a class', () => {
    test.each`
      source
      ${'[class { }~, 1]'}
      ${'[class C extends D { unused const x = 1 }~, 1]'}
      ${'f(class { public m() => 1 }~)'}
      ${'(a ? (class { static { b() } })~ : (final class C { })~)'}
      ${'((class { constructor() { } })~.x~+ 1)'}
      ${'{ a: class { unused fn f() { } }~, b: 1 }'}
    `('is followed by a line break as whitespace inside a delimiter: $source', ({ source }) => {
      // The nodes keep what they hold private, so their text is compared.
      const parsed = (/** @type {string} */ whitespace) =>
        Fval1Stringifier.stringify(FlanParser.parseExpression(
          source.replaceAll('~', whitespace), null));

      expect(parsed('\n')).toBe(parsed(' '));
    });

    test('ends its statement at a line break', () => {
      const { body } = FlanParser.parseProgram(
        'unused class C { }\n1 as Int');

      expect(/** @type {*} */ (body).funcs).toHaveLength(1);
      expect(/** @type {*} */ (body).statements).toHaveLength(1);
    });

    test.each`
      code
      ${'=> class(*#.m())'}
      ${'=> 1 + class(*#.m())'}
      ${'=> !class(*#.m()).x'}
      ${'class(*#.m())'}
    `('has a message applied to it in its code: $code', ({ code }) => {
      const source  = `class C { public p() { ${code} } }`;
      const [cls]   = /** @type {*} */ (
        FlanParser.parseProgram(`unused ${source}`).body).funcs;
      const applied = Fval1Stringifier.stringify(cls);

      expect(applied).toContain('name: @class');
      expect(applied).toContain('name: @m');
    });
  });

  describe('spans', () => {
    /**
     * Gets the text of each node's span in a tree, walking the nodes (which
     * are pickles) through their payloads.
     *
     * @param {*} value The tree, or a part of one.
     * @param {Array<string>} codePoints The source, as code points.
     * @param {Array<string>} texts Where the texts go.
     * @returns {Array<string>} `texts`.
     */
    function spanTextsOf(value, codePoints, texts = []) {
      if (value instanceof FabricPickle) {
        const span = /** @type {*} */ (value).span;

        if ((span?.start ?? null) !== null) {
          texts.push(codePoints.slice(span.start, span.start + span.length)
            .join(''));
        }
        spanTextsOf(value.payload, codePoints, texts);
      } else if (value instanceof FabricRecord) {
        for (const v of value.values()) {
          spanTextsOf(v, codePoints, texts);
        }
      } else if (value instanceof FabricArray) {
        for (let i = 0; i < value.length; i++) {
          spanTextsOf(value.getElseNull(i), codePoints, texts);
        }
      }

      return texts;
    }

    test.each`
      text
      ${'const x = 1 + @a // c\nx'}
      ${'const x = 1 + @a /* c */\nx'}
      ${'const x = 1 + @a   \nx'}
      ${'(1 + @a // c\n + 2)'}
      ${'(1 + @a /* c */ + 2)'}
      ${'x.y + 1 /* c */'}
      ${'x.y(1) // c'}
      ${'[1 /* c */ + 2, 3 // c\n * 4]'}
      ${'{ a: 1 /* c */ + 2, b: @b // c\n .c }'}
      ${'[0 /* c */: 1]'}
      ${'a && b /* c */ || c // c'}
      ${'a ? b : c /* c */'}
      ${'!a // c'}
      ${'f(1 /* c */, x /* c */ + 2)'}
      ${'{ const v = a /* c */; => v /* c */ }'}
    `('ends each node\'s span with its last token, before what follows it: $text', ({ text }) => {
      const program = FlanParser.parseTopLevelProgram(text);
      const texts   = spanTextsOf(program, [...text]);

      expect(texts.length).toBeGreaterThan(0);
      for (const t of texts) {
        expect(t).not.toMatch(/(\s|\*\/|\/\/ c)$/);
      }
    });

    test('covers a comment between two of a node\'s tokens', () => {
      const text  = '1 /* c */ + 2';
      const texts = spanTextsOf(FlanParser.parseExpression(text), [...text]);

      expect(texts).toContain(text);
    });
  });

  describe('limits of the text and its numbers', () => {
    test('holds a program read in chunks to the bound on strings', () => {
      // The parser keeps a program's text, as one string, for the spans of
      // its nodes; a program given in chunks that would pass the bound is
      // the error any text read as one string is, not the engine's.
      const text = 'const a = 1\n=> a';

      StringUtil._testing_withMaxLength(10, () => {
        expect(() => FlanParser.parseBlock(chunkySource(text), 'f'))
          .toThrow('Text too long: more than 10 UTF-16 code units.');
      });
      expect(FlanParser.parseBlock(chunkySource(text), 'f'))
        .toBeDefined();
    });

    test('converts a long number read first in a block when it is used', () => {
      // `{` then a number is read, for record-or-block, as a record key,
      // where a long number is not converted; as a block's first statement
      // it is then converted, with its checks.
      FabricInt._testing_withMaxBits(8, () => {
        const block = FlanParser.parseBlock('{ 255 == 1\n5 }', 'f');

        expect(block).toBeDefined();
        expect(() => FlanParser.parseBlock('{ 99999999999 == 1\n5 }', 'f'))
          .toThrow('f:1:3: `int` too large: more than 8 bits.');
      });
    });
  });
});
