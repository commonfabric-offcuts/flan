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
      new FabricSymbol('@light | @dark'),
      new FabricSymbol('Int | String'),
      new FabricSymbol('[...Int]'),
      new FabricSymbol('Pos')
    ]));
  });

  test('`union` and `arrayOf` work with user-defined guard objects and reject non-boolean `.accepts()`', () => {
    const result = run(`
      import { arrayOf, union } from core:guards

      class Even {
        public accepts(x) => (x instanceof Int) && ((x % 2) == 0)
        public assertAccepts(x) {
          if (!this.accepts(x)) {
            throw #core.problem.NotAccepted@1 { className: x.class.name, guard: @Even }
          }
        }
      }

      const even = new Even()
      const EvenOrStr = union(even, String)
      const Evens = arrayOf(even)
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
      new FabricSymbol('Even | String'),
      new FabricSymbol('[...Even]'),
      FabricBoolean.TRUE,
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      FabricBoolean.TRUE,
      FabricBoolean.FALSE
    ]));

    expect(() => run(`
      import { union } from core:guards
      class Broken {
        public accepts(unused x) => 42
        public assertAccepts(unused x) {}
      }
      const g = union(new Broken(), String)
      => g.accepts(1)
    `)).toThrow(
      'The result of `.accepts()` must be a `Boolean`; got a value of class `Int`.');
  });

  test('`from` propagates predicate throws and checks argument/keyword errors', () => {
    expect(() => run(`
      import { from } from core:guards
      const g = from(fn (-) { throw #my.Boom@1 {} })
      => g.assertAccepts(1)
    `)).toThrow('#my.Boom@1{}');

    expect(() => run(`
      import { from } from core:guards
      => from(123)
    `)).toThrow('Cannot call a value of class `Int`.');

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
      class HalfGuard { public accepts(unused x) => true }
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
      const remoteGuard = remote[@exactOk]
      const remoteUnion = remote[@intOrStr]
      const remoteFn = remote[@isEven]
      const combined = union(Int, remoteGuard)
      const arrOfRemoteUnion = arrayOf(remoteUnion)
      const fromRemoteFn = from(remoteFn)
      const fromRemoteFnNamed = from(remoteFn, name: @RemoteEven)
      fn take(x :: combined) => x
      => [
        remoteGuard.accepts(@ok),
        remoteGuard.accepts(@no),
        combined.accepts(1),
        combined.accepts(@ok),
        combined.accepts("no"),
        take(@ok),
        arrOfRemoteUnion.name,
        arrOfRemoteUnion.accepts([1, "a"]),
        arrOfRemoteUnion.accepts([true]),
        fromRemoteFn.name,
        fromRemoteFn.accepts(4),
        fromRemoteFn.accepts(3),
        fromRemoteFnNamed.name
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
      new FabricSymbol('[...(Int | String)]'),
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('(guard)'),
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('RemoteEven')
    ]));
  });

  test('`from` with a callable user object defaults to `(guard)`, not its class name', () => {
    const result = run(`
      import { from } from core:guards
      class Positive {
        public "op ()"(n) => (n instanceof Int) && (n > 0)
      }
      const g1 = from(new Positive())
      const g2 = from(new Positive(), name: @MyPos)
      => [g1.name, g1.iota.name ?? @none, g1.accepts(5), g1.accepts(-1), g2.name]
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricSymbol('(guard)'),
      new FabricSymbol('none'),
      FabricBoolean.TRUE,
      FabricBoolean.FALSE,
      new FabricSymbol('MyPos')
    ]));
  });

  test('instance and static member guards (`let` and `const`) work with `core:guards`', () => {
    const result = run(`
      import { oneOf, union } from core:guards
      const Mode = oneOf(@light, @dark)
      const IntOrStr = union(Int, String)
      class Box {
        static let s :: Mode = @light
        let m :: IntOrStr = 1
        public setM(v) { m = v }
        public getM() => m
        static public setS(v) { s = v }
        static public getS() => s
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
      const Mode = oneOf(@light, @dark)
      class Box {
        static let s :: Mode = @light
        static public setS(v) { s = v; => s }
      }
      Box.setS(@auto)
    `)).toThrow(
      'The value must be accepted by `@light | @dark`; got a value of class `Symbol`.');

    expect(() => run(`
      import { union } from core:guards
      const IntOrStr = union(Int, String)
      class Box {
        let m :: IntOrStr = 1
        public setM(v) { m = v; => m }
      }
      (new Box()).setM(true)
    `)).toThrow(
      'The value must be accepted by `Int | String`; got a value of class `Boolean`.');
  });

  test('`MethodResult` is thrown through `arrayOf` when a custom guard `.accepts()` returns non-boolean', () => {
    expect(() => run(`
      import { arrayOf } from core:guards
      class Broken {
        public accepts(unused x) => 42
        public assertAccepts(unused x) {}
      }
      const g = arrayOf(new Broken())
      => g.accepts([1])
    `)).toThrow(
      'The result of `.accepts()` must be a `Boolean`; got a value of class `Int`.');
  });

  test('`from` uses string `name:` and inherits named function name', () => {
    const result = run(`
      import { from } from core:guards
      fn nonEmpty(s) => (s instanceof String) && (s.length > 0)
      const g1 = from(nonEmpty)
      const g2 = from(fn (x) => x == 0, name: "zero")
      const g3 = from(fn (x) => x == 0)
      => [g1.name, g2.name, g3.name, g1.iota.name, g2.iota.name, g3.iota.name ?? @none]
    `);

    expect(result).toStrictEqual(new FabricArray([
      new FabricSymbol('nonEmpty'),
      new FabricSymbol('zero'),
      new FabricSymbol('(guard)'),
      new FabricString('nonEmpty'),
      new FabricString('zero'),
      new FabricSymbol('none')
    ]));
  });
});
