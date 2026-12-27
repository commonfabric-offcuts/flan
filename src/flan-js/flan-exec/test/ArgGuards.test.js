import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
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

describe('argument guards', () => {
  test('checks positional, optional, rest, keyword, and keyword-rest arguments', () => {
    const result = runProgram(`
      class OnlyIntsGuard {
        public assertAccepts(xs) :: void {
          Array.assertAccepts(xs)
          xs.forEach(fn (-, v) { Int.assertAccepts(v) })
        }
      }
      class OnlyStringsGuard {
        public assertAccepts(r) :: void {
          Record.assertAccepts(r)
          r.forEach(fn (-, v) { String.assertAccepts(v) })
        }
      }
      const OnlyInts    = new OnlyIntsGuard()
      const OnlyStrings = new OnlyStringsGuard()
      fn f(
        a :: Int,
        unused b :: String,
        c :: ?Int,
        ...rest :: OnlyInts,
        from: start :: ?Int,
        :flag :: Boolean,
        :label :: ?String,
        ...: kws :: OnlyStrings
      ) :: Array => [a, c ?? 0, rest, start ?? -1, flag, label ?? "none", kws]
      => [
        f(1, "x", flag: true),
        f(1, "x", 2, 3, 4, from: 5, flag: false, label: "ok", extra: "hi")
      ]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT)).toBe(
      '[[1,0,[],-1,true,"none",{}],[1,2,[3,4],5,false,"ok",{extra:"hi"}]]');
  });

  test('omitted optional arguments are not checked', () => {
    const result = runProgram(`
      const NotAType = 42
      fn f(x :: ?NotAType, k: v :: ?NotAType) :: Array => [x?, v?]
      => [f(), f(k: ?void)]
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[[false,false],[false,false]]');

    // A `void` guard still fails when the function is constructed,
    // even if every call would omit the optional argument.
    const err = errorOf('const ?Unset = void\nfn f(x :: ?Unset) => x?\n=> f()');

    expect(err.catalogMessage).toBe(
      'Cannot use an expression which produces `void` as the receiver of a '
      + 'method call.');
  });

  test('throws `NotAccepted` at the call site', () => {
    const err = errorOf('fn f(x :: Int) => x\n=> f("bad")');

    expect(err.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
    expect(err.span).toStrictEqual({ path: 'p', start: 23, length: 8 });

    const caught = runProgram(`
      fn f(x :: Int) => x
      => try { => f("bad") } catch (e) { => [e.problem, e.stack.length] }
    `);

    expect(Fval1Stringifier.stringify(caught, Fval1Stringifier.COMPACT)).toBe(
      '[#core.problem.NotAccepted@1{className:@String,guardName:@Int},1]');
  });

  test('checks arguments in declaration order', () => {
    const err = errorOf(`
      fn f(a :: Int, b :: String) => [a, b]
      => f("no", 1)
    `);

    expect(err.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('checks `unused` annotated arguments', () => {
    const err = errorOf('fn f(unused x :: Int) :: Int => 1\n=> f("no")');

    expect(err.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('checks keyword arguments', () => {
    const err = errorOf('fn f(from: start :: Int) => start\n=> f(from: "no")');

    expect(err.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('resolves guard names in the scope around the function, not its arguments', () => {
    const result = runProgram(`
      const G = Int
      fn f(G, x :: G) => [G, x]
      => f("not a guard", 42)
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('["not a guard",42]');

    const err = errorOf(`
      const G = Int
      fn f(G, x :: G) => [G, x]
      => f(String, "bad")
    `);

    expect(err.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('resolves guard names around a named function expression, not its own name', () => {
    const result = runProgram(`
      const G = Int
      const g = fn G(x :: G) => [G.name, x]
      => g(5)
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('[@G,5]');
  });

  test('allows classes declared later as argument guards, and throws for `let` bindings', () => {
    const result = runProgram(`
      fn g(p :: Point) :: Int => p.x
      class Point {
        const x
        constructor(x :: Int) {}
        public "get x"() :: Int => x
      }
      => g(new Point(7))
    `);

    expect(Fval1Stringifier.stringify(result, Fval1Stringifier.COMPACT))
      .toBe('7');

    expect(errorOf('let G = Int\nfn f(x :: G) => x\n=> f(1)').catalogMessage)
      .toBe('Cannot use `G` as a guard: it is a `let` variable.');
  });

  test('works with user-defined guards throwing `NotAccepted` or custom errors', () => {
    const err = errorOf(`
      class PositiveGuard {
        public assertAccepts(x) :: void {
          Int.assertAccepts(x)
          if (x <= 0) {
            throw #core.problem.NotAccepted@1 {
              guardName: @Positive,
              className: x.class.name
            }
          }
        }
      }
      const Positive = new PositiveGuard()
      fn f(n :: Positive) => n
      => f(-3)
    `);

    expect(err.value.problem.tag.string).toBe('core.problem.NotAccepted@1');
    expect(err.value.problem.payload.getElseNull('guardName').string)
      .toBe('Positive');

    // A nested guarded function's `NotAccepted` passes through unchanged.
    const nested = errorOf(`
      fn inner(y :: String) => y
      class FailingGuard {
        public assertAccepts(unused x) :: void { inner(1) }
      }
      const Failing = new FailingGuard()
      fn outer(x :: Failing) => x
      => outer(1)
    `);

    expect(nested.catalogMessage).toBe(
      'The value must be accepted by `String`; got a value of class `Int`.');

    // A custom problem propagates unchanged.
    const custom = runProgram(`
      class OddGuard {
        public assertAccepts(x) :: void {
          if ((x % 2) == 0) { throw #my.Even@1(x) }
        }
      }
      const Odd = new OddGuard()
      fn f(n :: Odd) => n
      => try { => f(4) } catch (e) { => e.problem }
    `);

    expect(Fval1Stringifier.stringify(custom, Fval1Stringifier.COMPACT))
      .toBe('#my.Even@1(4)');
  });

  test('reports missing `assertAccepts` on a non-guard value', () => {
    const err = errorOf('const NotAGuard = 42\nfn f(x :: NotAGuard) => x\n=> f(1)');

    expect(err.catalogMessage)
      .toBe('Cannot call `.assertAccepts()` on a value of class `Int`.');
  });

  test('checks annotated constructor arguments named like instance variables', () => {
    const posErr = errorOf(`
      class C {
        const v
        constructor(v :: Int) {}
        public get() => v
      }
      => new C("a")
    `);

    expect(posErr.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test('uses reference wording for a reserved word in guard position', () => {
    expect(() => FlanParser.parseProgram('fn f(x :: this) => x'))
      .toThrow('Cannot use `this` as a name: it is a reserved word.');
    expect(() => FlanParser.parseProgram('fn f(x :: true) => x'))
      .toThrow('Cannot use `true` as a name: it is a reserved word.');
  });

  test('supports `#ident("...")` guard names and works on methods and constructors', () => {
    const result = runProgram(`
      const #ident("my int") = Int
      class Box {
        const value
        constructor(value :: #ident("my int")) {}
        public add(n :: #ident("my int")) :: Int => value + n
        static public of(v :: #ident("my int")) :: Box => new Box(v)
      }
      => Box.of(3).add(4)
    `);

    expect(result.value).toBe(7n);
  });

  test('keeps `guard` in the AST across FVAL1 round-trip and AST analyses', () => {
    const ast   = FlanParser.parseProgram('fn f(x :: Int) => x\n=> f(1)');
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    // `FreeVariables` includes the outer `G` even when an argument is named
    // `G`.
    const fnExpr = FlanParser.parseExpression('fn (G, x :: G) => [G, x]');

    expect(FreeVariables.of(fnExpr)).toEqual(['G']);

    // `UnusedBindings` sees outer `G` as used, and argument `G` as unused.
    expect(() => FlanParser.parseExpression(
      '{ const G = Int; => fn (G, x :: G) => x }'
    )).toThrow(/Unused argument `G`/);

    expect(() => FlanParser.parseExpression(
      '{ const G = Int; => fn (unused G, x :: G) => x }'
    )).not.toThrow();

    // `OwnDeclarationUses` catches `const G = fn (x :: G) => x`.
    expect(() => FlanParser.parseExpression(
      '{ const G = fn (x :: G) => x; => G }'
    )).toThrow(/Cannot use `G` in its own declaration/);
  });

  test('checks guarded placeholders without binding them', () => {
    const ok = runProgram(`
      fn all(- :: Int, - :: ?String, ...- :: Array, k: - :: Int, m: - :: ?String, ...: - :: Record) :: Symbol => @ok
      => [
        all(1, k: 2),
        all(1, "s", 3, 4, k: 2, m: "t", extra: true),
        all(1, ?void, k: 2, m: ?void)
      ]
    `);

    expect(Fval1Stringifier.stringify(ok, Fval1Stringifier.COMPACT))
      .toBe('[@ok,@ok,@ok]');

    const posErr = errorOf('fn f(- :: Int) :: Int => 1\n=> f("no")');

    expect(posErr.catalogMessage)
      .toBe('The value must be accepted by `Int`; got a value of class `String`.');

    const optErr = errorOf('fn f(- :: ?Int) :: Int => 1\n=> f("no")');

    expect(optErr.catalogMessage)
      .toBe('The value must be accepted by `Int`; got a value of class `String`.');

    const restErr = errorOf('fn f(...- :: Int) :: Int => 1\n=> f(1)');

    expect(restErr.catalogMessage)
      .toBe('The value must be accepted by `Int`; got a value of class `Array`.');

    const kwRestErr = errorOf('fn f(...: - :: Int) :: Int => 1\n=> f(a: 1)');

    expect(kwRestErr.catalogMessage)
      .toBe('The value must be accepted by `Int`; got a value of class `Record`.');

    const kwErr = errorOf('fn f(k: - :: Int) :: Int => 1\n=> f(k: "no")');

    expect(kwErr.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');

    const optKwErr = errorOf('fn f(k: - :: ?Int) :: Int => 1\n=> f(k: "no")');

    expect(optKwErr.catalogMessage).toBe(
      'The value must be accepted by `Int`; got a value of class `String`.');
  });

  test.each([
    ['catch name', 'try { 1 } catch (e :: Error) { 2 }'],
    ['union guard', 'fn f(x :: Int | String) => x'],
    ['array guard', 'fn f(x :: [...Int]) => x'],
    ['namespace ref', 'import base from core:base\nfn f(x :: base.Int) => x'],
    ['literal guard', 'fn f(x :: 1) => x'],
    ['missing guard', 'fn f(x ::) => x']
  ])('throws for invalid syntax: %s', (label_unused, text) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(FlanSyntaxError);
  });
});
