import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricPickle, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanAst, FreeVariables } from '@this/flan-ast';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Parses and evaluates a Flan program in a fresh core vat, returning its
 * result value (or `null` for `void`).
 *
 * @param {string} text The program text.
 * @returns {*} The result.
 */
const runProgram = (text) => {
  const vat     = new Vat(ImportSources.CORE);
  const program = FlanParser.parseProgram(text, 'p');

  return vat.prepareProgram(program).evaluateElseNull(vat.globalEnvironment);
};

/**
 * Runs a program and returns the thrown error, asserting it is of the given
 * class.
 *
 * @param {string} text The program text.
 * @param {*} errorClass The expected error class.
 * @returns {*} The thrown error.
 */
const errorOf = (text, errorClass = FlanRuntimeError) => {
  try {
    runProgram(text);
  } catch (e) {
    expect(e).toBeInstanceOf(errorClass);
    return e;
  }

  throw new Error('Did not throw.');
};

describe('parameter type annotations', () => {
  test('checks positional, optional, rest, keyword, and keyword-rest parameters', () => {
    const result = runProgram(`
      class OnlyInts {
        public assertAccepts(xs) {
          Array.assertAccepts(xs)
          xs.forEach(fn (-, v) { Int.assertAccepts(v) })
        }
      }
      class OnlyStrings {
        public assertAccepts(r) {
          Record.assertAccepts(r)
          r.forEach(fn (-, v) { String.assertAccepts(v) })
        }
      }
      const onlyInts    = new OnlyInts()
      const onlyStrings = new OnlyStrings()
      fn f(
        a :: Int,
        unused b :: String,
        ?c :: Int,
        ...rest :: onlyInts,
        from: ?start :: Int,
        :flag :: Boolean,
        :?label :: String,
        ...: kws :: onlyStrings
      ) => [a, c ?? 0, rest, start ?? -1, flag, label ?? "none", kws]
      => [
        f(1, "x", flag: true),
        f(1, "x", 2, 3, 4, from: 5, flag: false, label: "ok", extra: "hi")
      ]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT)).toBe(
      '[[1,0,[],-1,true,"none",{}],[1,2,[3,4],5,false,"ok",{extra:"hi"}]]');
  });

  test('omitted optional parameters are not checked', () => {
    const result = runProgram(`
      let ?Unset
      fn f(?x :: Unset, k: ?v :: Unset) => [x?, v?]
      => [f(), f(k: ?void)]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[[false,false],[false,false]]');
  });

  test('throws `NotAccepted` with `parameter`, placed at the call site', () => {
    const err = errorOf('fn f(x :: Int) => x\n=> f("bad")');

    expect(err.catalogMessage).toBe(
      'Parameter `x` must be accepted by `Int`; got a value of class `String`.');
    expect(err.span).toStrictEqual({ path: 'p', start: 23, length: 8 });

    const caught = runProgram(`
      fn f(x :: Int) => x
      => try { => f("bad") } catch (e) { => [e.problem, e.stack.length] }
    `);

    expect(Fval1Stringifier.stringify(caught, Fval1Stringifier.COMPACT)).toBe(
      '[#core.problem.NotAccepted@1{className:@String,parameter:@x,predicate:@Int},1]');
  });

  test('checks parameters in parameter order', () => {
    const err = errorOf(`
      fn f(a :: Int, b :: String) => [a, b]
      => f("no", 1)
    `);

    expect(err.catalogMessage).toBe(
      'Parameter `a` must be accepted by `Int`; got a value of class `String`.');
  });

  test('checks `unused` annotated parameters', () => {
    const err = errorOf('fn f(unused x :: Int) => 1\n=> f("no")');

    expect(err.catalogMessage).toBe(
      'Parameter `x` must be accepted by `Int`; got a value of class `String`.');
  });

  test('uses the keyword name for keyword parameters in `NotAccepted`', () => {
    const err = errorOf('fn f(from: start :: Int) => start\n=> f(from: "no")');

    expect(err.catalogMessage).toBe(
      'Parameter `from` must be accepted by `Int`; got a value of class `String`.');
  });

  test('resolves type names in the scope around the function, not its parameters', () => {
    const result = runProgram(`
      const T = Int
      fn f(T, x :: T) => [T, x]
      => f("not a type", 42)
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('["not a type",42]');

    const err = errorOf(`
      const T = Int
      fn f(T, x :: T) => [T, x]
      => f(String, "bad")
    `);

    expect(err.catalogMessage).toBe(
      'Parameter `x` must be accepted by `Int`; got a value of class `String`.');
  });

  test('resolves type names around a named function expression, not its own name', () => {
    const result = runProgram(`
      const T = Int
      const g = fn T(x :: T) => [T.name, x]
      => g(5)
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[@T,5]');
  });

  test('reads mutable outer bindings and forward class declarations at call time', () => {
    const result = runProgram(`
      let T = Int
      fn f(x :: T) => x
      const a = f(1)
      T = String
      const b = f("ok")
      fn g(p :: Point) => p.x
      class Point {
        const x
        constructor(x :: Int) {}
        public "get x"() => x
      }
      => [a, b, g(new Point(7))]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[1,"ok",7]');
  });

  test('works with user-defined predicates throwing `NotAccepted` or custom errors', () => {
    const err = errorOf(`
      class Positive {
        public assertAccepts(x) {
          Int.assertAccepts(x)
          if (x <= 0) {
            throw #core.problem.NotAccepted@1 {
              predicate: @Positive,
              className: x.class.name
            }
          }
        }
      }
      const positive = new Positive()
      fn f(n :: positive) => n
      => f(-3)
    `);

    expect(err.value.problem.tag.string).toBe('core.problem.NotAccepted@1');
    expect(err.value.problem.payload.getElseNull('parameter')).toBeNull();
    expect(err.value.problem.payload.getElseNull('predicate').string)
      .toBe('Positive');

    // A nested typed function's `NotAccepted` keeps its own `parameter`.
    const nested = errorOf(`
      fn inner(y :: String) => y
      class BadPred {
        public assertAccepts(unused x) { inner(1) }
      }
      const badPred = new BadPred()
      fn outer(x :: badPred) => x
      => outer(1)
    `);

    expect(nested.catalogMessage).toBe(
      'Parameter `y` must be accepted by `String`; got a value of class `Int`.');

    // A custom problem propagates unchanged.
    const custom = runProgram(`
      class Odd {
        public assertAccepts(x) {
          if ((x % 2) == 0) { throw #my.Even@1(x) }
        }
      }
      const odd = new Odd()
      fn f(n :: odd) => n
      => try { => f(4) } catch (e) { => e.problem }
    `);

    expect(Fval1Stringifier.stringify(custom, Fval1Stringifier.COMPACT))
      .toBe('#my.Even@1(4)');
  });

  test('reports missing `assertAccepts` on a non-predicate type', () => {
    const err = errorOf('const NotAType = 42\nfn f(x :: NotAType) => x\n=> f(1)');

    expect(err.catalogMessage)
      .toBe('Cannot call `.assertAccepts()` on a value of class `Int`.');
  });

  test('reports written names for renamed constructor parameters', () => {
    const posErr = errorOf(`
      class C {
        const v
        constructor(v :: Int) {}
        public get() => v
      }
      => new C("a")
    `);

    expect(posErr.catalogMessage).toBe(
      'Parameter `v` must be accepted by `Int`; got a value of class `String`.');

    // Rest and keyword-rest constructor parameters named like instance
    // variables report their written names, and `#ident("param x")` /
    // `#ident("x 2")` are not confused with renamed parameters.
    const restErr = errorOf(`
      class BadRest {
        const xs
        constructor(...xs :: Int) {}
        public get() => xs
      }
      => new BadRest(1)
    `);

    expect(restErr.catalogMessage).toBe(
      'Parameter `xs` must be accepted by `Int`; got a value of class `Array`.');

    const kwRestErr = errorOf(`
      class BadKwRest {
        const opts
        constructor(...: opts :: Int) {}
        public get() => opts
      }
      => new BadKwRest(a: 1)
    `);

    expect(kwRestErr.catalogMessage).toBe(
      'Parameter `opts` must be accepted by `Int`; '
      + 'got a value of class `Record`.');

    const collidingErr = errorOf(`
      class Collide {
        const x
        constructor(unused #ident("param x") :: Int, x :: String) {}
        public get() => x
      }
      => new Collide(1, 2)
    `);

    expect(collidingErr.catalogMessage).toBe(
      'Parameter `x` must be accepted by `String`; '
      + 'got a value of class `Int`.');

    const literalParamNameErr = errorOf(`
      class Collide {
        const x
        constructor(unused #ident("param x") :: Int, x :: String) {}
        public get() => x
      }
      => new Collide("bad", "ok")
    `);

    expect(literalParamNameErr.catalogMessage).toBe(
      'Parameter `param x` must be accepted by `Int`; '
      + 'got a value of class `String`.');

    const numberedIvarErr = errorOf(`
      class Numbered {
        const #ident("x 2")
        constructor(#ident("x 2") :: Int) {}
        public get() => #ident("x 2")
      }
      => new Numbered("bad")
    `);

    expect(numberedIvarErr.catalogMessage).toBe(
      'Parameter `x 2` must be accepted by `Int`; '
      + 'got a value of class `String`.');
  });

  test('uses reference wording for a reserved word in type position', () => {
    expect(() => FlanParser.parseProgram('fn f(x :: this) => x'))
      .toThrow('Cannot use `this` as a name: it is a reserved word.');
    expect(() => FlanParser.parseProgram('fn f(x :: true) => x'))
      .toThrow('Cannot use `true` as a name: it is a reserved word.');
  });

  test('supports `#ident("...")` type names and works on methods and constructors', () => {
    const result = runProgram(`
      const #ident("my int") = Int
      class Box {
        const value
        constructor(value :: #ident("my int")) {}
        public add(n :: #ident("my int")) => value + n
        static public of(v :: #ident("my int")) => new Box(v)
      }
      => Box.of(3).add(4)
    `);

    expect(result.value).toBe(7n);
  });

  test('keeps `type` in the AST across FVAL1 round-trip and AST analyses', () => {
    const ast   = FlanParser.parseProgram('fn f(x :: Int) => x\n=> f(1)');
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    // `FreeVariables` includes the outer `T` even when a parameter is named
    // `T`.
    const fnExpr = FlanParser.parseExpression('fn (T, x :: T) => [T, x]');

    expect(FreeVariables.of(fnExpr)).toEqual(['T']);

    // `UnusedBindings` sees outer `T` as used, and parameter `T` as unused.
    expect(() => FlanParser.parseExpression(
      '{ const T = Int; => fn (T, x :: T) => x }'
    )).toThrow(/Unused parameter `T`/);

    expect(() => FlanParser.parseExpression(
      '{ const T = Int; => fn (unused T, x :: T) => x }'
    )).not.toThrow();

    // `OwnDeclarationUses` catches `const T = fn (x :: T) => x`.
    expect(() => FlanParser.parseExpression(
      '{ const T = fn (x :: T) => x; => T }'
    )).toThrow(/Cannot use `T` in its own declaration/);
  });

  test.each([
    ['placeholder', 'fn f(- :: Int) => 1'],
    ['optional placeholder', 'fn f(?- :: Int) => 1'],
    ['rest placeholder', 'fn f(...- :: Any) => 1'],
    ['keyword placeholder', 'fn f(k: - :: Int) => 1'],
    ['keyword rest placeholder', 'fn f(...: - :: Any) => 1'],
    ['catch parameter', 'try { 1 } catch (e :: Error) { 2 }'],
    ['return type', 'fn f(x) :: Int => x'],
    ['const declaration', 'const x :: Int = 1'],
    ['let declaration', 'let x :: Int = 1'],
    ['union type', 'fn f(x :: Int | String) => x'],
    ['array type', 'fn f(x :: [...Int]) => x'],
    ['namespace ref', 'import base from core:base\nfn f(x :: base.Int) => x'],
    ['literal type', 'fn f(x :: 1) => x'],
    ['missing type', 'fn f(x ::) => x']
  ])('rejects invalid syntax: %s', (label_unused, text) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(FlanSyntaxError);
  });

  test('AST `NotAccepted` pickle with `parameter` round-trips through `FabricPickle`', () => {
    const pickle = new FabricPickle(
      new FabricSymbol('core.problem.NotAccepted@1'),
      new FabricRecord([
        ['className', new FabricSymbol('String')],
        ['parameter', new FabricSymbol('x')],
        ['predicate', new FabricSymbol('Int')]
      ]));

    expect(Fval1Stringifier.stringify(pickle, Fval1Stringifier.COMPACT)).toBe(
      '#core.problem.NotAccepted@1{className:@String,parameter:@x,predicate:@Int}');
  });
});
