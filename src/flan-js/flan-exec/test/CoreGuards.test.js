import {
  FabricArray, FabricBoolean, FabricInt, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, Vat, VatMaker } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * Evaluates a Flan program in a fresh vat with `core:` sources.
 *
 * @param {string} source The Flan program text.
 * @returns {*} The evaluated value.
 */
const run = (source) => {
  const vat     = new Vat(ImportSources.CORE);
  const program = FlanParser.parseProgram(source, 'test');

  return vat.prepareProgram(program).evaluateElseNull(vat.globalEnvironment);
};

describe('`core:guards` in Flan', () => {
  test('`exact`, `union`, `oneOf`, `arrayOf`, and `from` work directly and through `::`', () => {
    const result = run(`
      import { Guard } from core:base
      import guards from core:guards

      const Yes = guards.exact(true)
      const Mode = guards.oneOf(@light, @dark)
      const IntOrStr = guards.union(Int, String)
      const Ints = guards.arrayOf(Int)
      const Pos = guards.from(fn (n) => (n instanceof Int) && (n > 0), name: @Pos)

      fn check(y :: Yes, m :: Mode, v :: IntOrStr, xs :: Ints, p :: Pos) :: IntOrStr {
        const local :: Ints = xs
        let acc :: IntOrStr = v
        acc = p + local.length
        => y ? acc : m
      }

      => [
        Yes instanceof Guard,
        guards.union(Int) == Int,
        guards.union(Int, Int) == Int,
        check(true, @light, "ok", [1, 2], 10),
        Ints.accepts([1, hole, 2]),
        Yes.name,
        Mode.name,
        IntOrStr.name,
        Ints.name,
        Pos.name
      ]
    `);

    expect(result).toStrictEqual(new FabricArray([
      FabricBoolean.TRUE,
      FabricBoolean.TRUE,
      FabricBoolean.TRUE,
      FabricInt.from(12n),
      FabricBoolean.FALSE,
      new FabricSymbol('(exact guard)'),
      new FabricSymbol('(union guard)'),
      new FabricSymbol('(union guard)'),
      new FabricSymbol('(array guard)'),
      new FabricSymbol('Pos')
    ]));
  });

  test('every constructor supports `name:`, `span:`, both, and neither', () => {
    const result = run(`
      import { arrayOf, exact, from, oneOf, union } from core:guards
      const sp = { path: "app.flan", start: 10, length: 5 }
      const p = fn (x) => x instanceof Int
      const cases = [
        [exact(@a), exact(@a, name: @ExactA), exact(@a, span: sp), exact(@a, name: "ExactStr", span: sp)],
        [union(Int, String), union(Int, String, name: @U), union(Int, String, span: sp), union(Int, String, name: "UStr", span: sp)],
        [oneOf(@a, @b), oneOf(@a, @b, name: @One), oneOf(@a, @b, span: sp), oneOf(@a, @b, name: "OneStr", span: sp)],
        [oneOf(@a), oneOf(@a, name: @OneSingle), oneOf(@a, span: sp), oneOf(@a, name: "OneSingleStr", span: sp)],
        [arrayOf(Int), arrayOf(Int, name: @Arr), arrayOf(Int, span: sp), arrayOf(Int, name: "ArrStr", span: sp)],
        [from(p), from(p, name: @Pred), from(p, span: sp), from(p, name: "PredStr", span: sp)]
      ]
      => cases.map(fn (-, row) => row.map(fn (-, g) => [g.name, g.iota.name ?? @none]))
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricArray([
        new FabricArray([new FabricSymbol('(exact guard)'), new FabricSymbol('none')]),
        new FabricArray([new FabricSymbol('ExactA'), new FabricString('ExactA')]),
        new FabricArray([new FabricSymbol('app.flan@10+5'), new FabricString('app.flan@10+5')]),
        new FabricArray([new FabricSymbol('ExactStr'), new FabricString('ExactStr')])
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('(union guard)'), new FabricSymbol('none')]),
        new FabricArray([new FabricSymbol('U'), new FabricString('U')]),
        new FabricArray([new FabricSymbol('app.flan@10+5'), new FabricString('app.flan@10+5')]),
        new FabricArray([new FabricSymbol('UStr'), new FabricString('UStr')])
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('(union guard)'), new FabricSymbol('none')]),
        new FabricArray([new FabricSymbol('One'), new FabricString('One')]),
        new FabricArray([new FabricSymbol('app.flan@10+5'), new FabricString('app.flan@10+5')]),
        new FabricArray([new FabricSymbol('OneStr'), new FabricString('OneStr')])
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('(exact guard)'), new FabricSymbol('none')]),
        new FabricArray([new FabricSymbol('OneSingle'), new FabricString('OneSingle')]),
        new FabricArray([new FabricSymbol('app.flan@10+5'), new FabricString('app.flan@10+5')]),
        new FabricArray([new FabricSymbol('OneSingleStr'), new FabricString('OneSingleStr')])
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('(array guard)'), new FabricSymbol('none')]),
        new FabricArray([new FabricSymbol('Arr'), new FabricString('Arr')]),
        new FabricArray([new FabricSymbol('app.flan@10+5'), new FabricString('app.flan@10+5')]),
        new FabricArray([new FabricSymbol('ArrStr'), new FabricString('ArrStr')])
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('(predicate guard)'), new FabricSymbol('none')]),
        new FabricArray([new FabricSymbol('Pred'), new FabricString('Pred')]),
        new FabricArray([new FabricSymbol('app.flan@10+5'), new FabricString('app.flan@10+5')]),
        new FabricArray([new FabricSymbol('PredStr'), new FabricString('PredStr')])
      ])
    ]));
  });

  test('`NotAccepted` messages and payloads reflect `name:`, `span:`, or neutral kind', () => {
    const result = run(`
      import { exact, union } from core:guards
      import { messageOf } from core:errors
      const Named   = exact(@ok, name: @Ok)
      const Sited   = exact(@ok, span: { path: "app.flan", start: 4, length: 9 })
      const Both    = exact(@ok, name: @Ok, span: { path: "app.flan", start: 4, length: 9 })
      const Neutral = union(Int, String)
      const Empty   = exact(@ok, span: {})
      const failOf   = fn (g) => try { => g.assertAccepts(false) } catch (e) { => [e.problem.payload.keys(), messageOf(e)] }
      => [failOf(Named), failOf(Sited), failOf(Both), failOf(Neutral), failOf(Empty)]
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricArray([
        new FabricArray([new FabricSymbol('className'), new FabricSymbol('guardName')]),
        new FabricString('The value must be accepted by `Ok`; got a value of class `Boolean`.')
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('className'), new FabricSymbol('span')]),
        new FabricString('The value must be accepted by the guard made at `app.flan@4+9`; got a value of class `Boolean`.')
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('className'), new FabricSymbol('guardName')]),
        new FabricString('The value must be accepted by `Ok`; got a value of class `Boolean`.')
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('className'), new FabricSymbol('guardName')]),
        new FabricString('The value must be accepted by `(union guard)`; got a value of class `Boolean`.')
      ]),
      new FabricArray([
        new FabricArray([new FabricSymbol('className'), new FabricSymbol('guardName')]),
        new FabricString('The value must be accepted by `(exact guard)`; got a value of class `Boolean`.')
      ])
    ]));
  });

  test('`union` wraps a single member or matching union when `name:` or locatable `span:` is given', () => {
    const result = run(`
      import { Guard } from core:base
      import { union } from core:guards
      const U1 = union(Int, String)
      const SingleNamed = union(Int, name: @MyInt)
      const SingleSited = union(Int, span: { path: "p", start: 2 })
      const SingleEmpty = union(Int, span: {})
      const Renamed     = union(U1, name: @IntOrStr)
      => [
        SingleNamed instanceof Guard,
        SingleNamed.name,
        SingleSited instanceof Guard,
        SingleSited.name,
        SingleEmpty == Int,
        Renamed == U1,
        Renamed.name
      ]
    `);

    expect(result).toStrictEqual(new FabricArray([
      FabricBoolean.TRUE,
      new FabricSymbol('MyInt'),
      FabricBoolean.TRUE,
      new FabricSymbol('p@2'),
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('IntOrStr')
    ]));
  });

  test('`union` and `arrayOf` work with user-defined guard objects and reject non-boolean `.accepts()`', () => {
    const result = run(`
      import { arrayOf, union } from core:guards

      class EvenGuard {
        public accepts(x) :: Boolean => (x instanceof Int) && ((x % 2) == 0)
        public assertAccepts(x) :: void {
          if (!this.accepts(x)) {
            throw #core.problem.NotAccepted@1 { className: x.class.name, guardName: @Even }
          }
        }
      }

      const Even = new EvenGuard()
      const EvenOrStr = union(Even, String)
      const Evens = arrayOf(Even)
      => [
        EvenOrStr.name,
        Evens.name,
        EvenOrStr.accepts(4),
        EvenOrStr.accepts("a"),
        EvenOrStr.accepts(3),
        Evens.accepts([2, 4]),
        Evens.accepts([2, 3])
      ]
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricSymbol('(union guard)'),
      new FabricSymbol('(array guard)'),
      FabricBoolean.TRUE,
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      FabricBoolean.TRUE,
      FabricBoolean.FALSE
    ]));

    expect(() => run(`
      import { union } from core:guards
      class Broken {
        public accepts(unused x) :: Int => 42
        public assertAccepts(unused x) :: void {}
      }
      const G = union(new Broken(), String)
      => G.accepts(1)
    `)).toThrow(
      'The result of `.accepts()` must be a `Boolean`; got a value of class `Int`.');
  });

  test('invalid `name:` and `span:` arguments are rejected by every constructor', () => {
    expect(() => run(`
      import { exact } from core:guards
      => exact(1, name: 123)
    `)).toThrow(
      'Keyword argument `name` must be a `Symbol` or a `String`; got a value of class `Int`.');

    expect(() => run(`
      import { union } from core:guards
      => union(Int, String, span: "p@1")
    `)).toThrow(
      'Keyword argument `span` must be a `Record`; got a value of class `String`.');

    expect(() => run(`
      import { oneOf } from core:guards
      => oneOf(@a, @b, span: { path: 1 })
    `)).toThrow(
      'Keyword argument `span` must be a span record: `path` must be a `string`.');

    expect(() => run(`
      import { arrayOf } from core:guards
      => arrayOf(Int, span: { start: -1 })
    `)).toThrow(
      'Keyword argument `span` must be a span record: `start` must be an `int`, not negative.');

    expect(() => run(`
      import { from } from core:guards
      => from(fn (-) => true, span: { length: "3" })
    `)).toThrow(
      'Keyword argument `span` must be a span record: `length` must be an `int`, not negative.');

    expect(() => run(`
      import { exact } from core:guards
      => exact(1, span: { start: 9007199254740992 })
    `)).toThrow(
      'Keyword argument `span` must be a span record: `start` too large: more than 9007199254740991.');

    expect(() => run(`
      import { exact } from core:guards
      => exact(1, span: { line: 3 })
    `)).toThrow(
      'Keyword argument `span` must be a span record: It has an unknown key, `line`.');

    // Invalid `span:` is still rejected even when `name:` is given.
    expect(() => run(`
      import { exact } from core:guards
      => exact(1, name: @One, span: { start: -5 })
    `)).toThrow(
      'Keyword argument `span` must be a span record: `start` must be an `int`, not negative.');

    expect(() => run(`
      import { exact } from core:guards
      => exact(1, foo: 2)
    `)).toThrow('Function `exact` takes no keyword argument `foo`.');
  });

  test('`from` propagates predicate throws and checks argument/keyword errors', () => {
    expect(() => run(`
      import { from } from core:guards
      const G = from(fn (-) { throw #my.Boom@1 {} })
      => G.assertAccepts(1)
    `)).toThrow('#my.Boom@1{}');

    expect(() => run(`
      import { from } from core:guards
      => from(123)
    `)).toThrow('Argument 1 of `from()` must be a value which can be called;'
      + ' got a value of class `Int`.');

    expect(() => run(`
      import { from } from core:guards
      => from(fn (-) => true, name: 123)
    `)).toThrow(
      'Keyword argument `name` must be a `Symbol` or a `String`; got a value of class `Int`.');
  });

  test('`union` and `arrayOf` reject non-guard arguments', () => {
    expect(() => run(`
      import { union } from core:guards
      => union(Int, 42)
    `)).toThrow(
      'Argument 2 of `union()` must be a guard; got a value of class `Int`.');

    expect(() => run(`
      import { arrayOf } from core:guards
      class HalfGuard { public accepts(unused x) :: Boolean => true }
      => arrayOf(new HalfGuard())
    `)).toThrow(
      'Argument 1 of `arrayOf()` must be a guard; got a value of class `HalfGuard`.');
  });

  test('`Guard` cannot be constructed with `new`', () => {
    expect(() => run(`
      import { Guard } from core:base
      => new Guard()
    `)).toThrow(FlanRuntimeError);
  });

  test('`Guard` crosses vats as a forwarder and works in `union`, `arrayOf`, `from`, and `::`', () => {
    const sources = ImportSources.CORE.withVatMaker(VatMaker.STANDARD);
    const vat     = new Vat(sources);
    const program = FlanParser.parseProgram(`
      import { flanCode } from core:dataFormats
      import { arrayOf, from, union } from core:guards

      const childSrc = flanCode.parse("import { exact, union } from core:guards; fn main(unused g) => { exactOk: exact(@ok), intOrStr: union(Int, String), isEven: fn isEven(n) => (n instanceof Int) && ((n % 2) == 0) }")
      const child = vats.make(childSrc)
      const remote = child.init({})
      const RemoteGuard = remote[@exactOk]
      const RemoteUnion = remote[@intOrStr]
      const remoteFn = remote[@isEven]
      const Combined = union(Int, RemoteGuard)
      const ArrOfRemoteUnion = arrayOf(RemoteUnion)
      const FromRemoteFn = from(remoteFn)
      const FromRemoteFnNamed = from(remoteFn, name: @RemoteEven)
      fn take(x :: Combined) :: Symbol => x
      => [
        RemoteGuard.accepts(@ok),
        RemoteGuard.accepts(@no),
        Combined.accepts(1),
        Combined.accepts(@ok),
        Combined.accepts("no"),
        take(@ok),
        ArrOfRemoteUnion.name,
        ArrOfRemoteUnion.accepts([1, "a"]),
        ArrOfRemoteUnion.accepts([true]),
        FromRemoteFn.name,
        FromRemoteFn.accepts(4),
        FromRemoteFn.accepts(3),
        FromRemoteFnNamed.name
      ]
    `, 'parent');
    const result = vat.prepareProgram(program)
      .evaluateElseNull(vat.environmentFor(program));

    expect(result).toStrictEqual(new FabricArray([
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      FabricBoolean.TRUE,
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('ok'),
      new FabricSymbol('(array guard)'),
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('(predicate guard)'),
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('RemoteEven')
    ]));
  });

  test('`from` with a callable user object defaults to `(predicate guard)`, not its class name', () => {
    const result = run(`
      import { from } from core:guards
      class Positive {
        public "op ()"(n) :: Boolean => (n instanceof Int) && (n > 0)
      }
      const G1 = from(new Positive())
      const G2 = from(new Positive(), name: @MyPos)
      const G3 = from(new Positive(), span: { path: "p", start: 1, length: 4 })
      => [G1.name, G1.iota.name ?? @none, G1.accepts(5), G1.accepts(-1), G2.name, G3.name]
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricSymbol('(predicate guard)'),
      new FabricSymbol('none'),
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('MyPos'),
      new FabricSymbol('p@1+4')
    ]));
  });

  test('instance and static member guards (`let` and `const`) work with `core:guards`', () => {
    const result = run(`
      import { oneOf, union } from core:guards
      const Mode = oneOf(@light, @dark, name: @Mode)
      const IntOrStr = union(Int, String, span: { path: "box.flan", start: 8, length: 6 })
      class Box {
        static let s :: Mode = @light
        let m :: IntOrStr = 1
        public setM(v) :: void { m = v }
        public getM() :: String => m
        static public setS(v) :: void { s = v }
        static public getS() :: Symbol => s
      }
      const b = new Box()
      b.setM("ok")
      Box.setS(@dark)
      => [b.getM(), Box.getS()]
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricString('ok'),
      new FabricSymbol('dark')
    ]));

    expect(() => run(`
      import { oneOf } from core:guards
      const Mode = oneOf(@light, @dark, name: @Mode)
      class Box {
        static let s :: Mode = @light
        static public setS(v) { s = v; => s }
      }
      Box.setS(@auto)
    `)).toThrow(
      'The value must be accepted by `Mode`; got a value of class `Symbol`.');

    expect(() => run(`
      import { union } from core:guards
      const IntOrStr = union(Int, String, span: { path: "box.flan", start: 8, length: 6 })
      class Box {
        let m :: IntOrStr = 1
        public setM(v) { m = v; => m }
      }
      (new Box()).setM(true)
    `)).toThrow(
      'The value must be accepted by the guard made at `box.flan@8+6`; '
      + 'got a value of class `Boolean`.');
  });

  test('`MethodResult` is thrown through `arrayOf` when a custom guard `.accepts()` returns non-boolean', () => {
    expect(() => run(`
      import { arrayOf } from core:guards
      class Broken {
        public accepts(unused x) :: Int => 42
        public assertAccepts(unused x) :: void {}
      }
      const G = arrayOf(new Broken())
      => G.accepts([1])
    `)).toThrow(
      'The result of `.accepts()` must be a `Boolean`; got a value of class `Int`.');
  });

  test('`from` uses `name:` > `span:` > named function name > `(predicate guard)`', () => {
    const result = run(`
      import { from } from core:guards
      fn nonEmpty(s) => (s instanceof String) && (s.length > 0)
      const G1 = from(nonEmpty)
      const G2 = from(nonEmpty, span: { path: "f.flan", start: 3, length: 8 })
      const G3 = from(nonEmpty, name: "zero", span: { path: "f.flan", start: 3, length: 8 })
      const G4 = from(fn (x) => x == 0)
      => [G1.name, G2.name, G3.name, G4.name, G1.iota.name, G2.iota.name, G3.iota.name, G4.iota.name ?? @none]
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricSymbol('nonEmpty'),
      new FabricSymbol('f.flan@3+8'),
      new FabricSymbol('zero'),
      new FabricSymbol('(predicate guard)'),
      new FabricString('nonEmpty'),
      new FabricString('f.flan@3+8'),
      new FabricString('zero'),
      new FabricSymbol('none')
    ]));
  });
});
