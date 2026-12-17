import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { Block, Class, ClassVar, FlanAst, FreeVariables, VarRef } from '@this/flan-ast';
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

describe('`const` class member type annotations', () => {
  test('checks instance initializers (simple and explicit constructors)', () => {
    expect(runProgram(
      'class C { const x :: Int = 42; public get() => x }\n=> new C().get()'
    ).value).toBe(42n);

    // Simple constructor failure is located at the annotation span.
    const simpleSrc = 'class C { const x :: Int = "no"; public get() => x }\n=> new C().get()';
    const simpleErr = errorOf(simpleSrc);

    expect(simpleErr.message).toBe(
      'p@21+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(simpleErr.span).toEqual({ path: 'p', start: 21, length: 3 });

    // Explicit constructor with an initializer failure is still located at
    // the annotation span.
    const explicitSrc = 'class C { const x :: Int = "no"; constructor(unused y) {}; public get() => x }\n=> new C(1).get()';
    const explicitErr = errorOf(explicitSrc);

    expect(explicitErr.message).toBe(
      'p@21+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(explicitErr.span).toEqual({ path: 'p', start: 21, length: 3 });

    // `unused const` member is still evaluated and checked.
    const unusedErr = errorOf('class C { unused const x :: Int = "no" }\n=> new C()');

    expect(unusedErr.message).toBe(
      'p@28+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(unusedErr.span).toEqual({ path: 'p', start: 28, length: 3 });
  });

  test('checks constructor arguments named like instance variables', () => {
    expect(runProgram(
      'class P {\n'
      + '  const x :: Int\n'
      + '  const ?y :: String\n'
      + '  constructor(x, ?y) {}\n'
      + '  public pair() => [x, y ?? "none"]\n'
      + '}\n'
      + 'const a = new P(3)\n'
      + 'const b = new P(4, "hi")\n'
      + '=> [a.pair(), b.pair()]'
    ).getElseNull(0).getElseNull(1).value).toBe('none');

    // Failure on a constructor argument is located at the argument's span.
    const src = 'class P { const x :: Int; constructor(x) {}; public get() => x }\n=> new P("no")';
    const err = errorOf(src);

    expect(err.message).toBe(
      'p@38+1: The value must be accepted by `Int`; got a value of class `String`.');
    expect(err.span).toEqual({ path: 'p', start: 38, length: 1 });

    // Keyword constructor argument bound to an instance variable.
    expect(runProgram(
      'class P { const x :: Int; constructor(x: x) {}; public get() => x }\n'
      + '=> new P(x: 9).get()'
    ).value).toBe(9n);
    expect(errorOf(
      'class P { const x :: Int; constructor(x: x) {}; public get() => x }\n'
      + '=> new P(x: "no")'
    ).span).toEqual({ path: 'p', start: 38, length: 4 });

    // Constructor argument that has both an argument type and a member type:
    // both checks run, the argument's first.
    const bothSrc =
      'class Base {}\n'
      + 'class Sub extends Base {}\n'
      + 'class P {\n'
      + '  const x :: Sub\n'
      + '  constructor(x :: Base) {}\n'
      + '  public get() => x\n'
      + '}\n';

    expect(runProgram(`${bothSrc}=> new P(new Sub()).get() instanceof Sub`).value)
      .toBe(true);

    // Fails the argument type (`Base`) first, at the `new P("no")` call site.
    const argFirstSrc = `${bothSrc}=> new P("no")`;
    const argFirstErr = errorOf(argFirstSrc);

    expect(argFirstErr.message).toMatch(/accepted by `Base`/);
    expect(argFirstErr.span).toEqual({
      path: 'p', start: argFirstSrc.indexOf('new P("no")'), length: 'new P("no")'.length
    });

    // Passes `Base`, fails the member type (`Sub`) second at the argument's
    // span.
    const memberSecondErr = errorOf(`${bothSrc}=> new P(new Base())`);

    expect(memberSecondErr.message).toMatch(/accepted by `Sub`/);
    expect(memberSecondErr.span).toEqual({
      path: 'p', start: bothSrc.indexOf('x :: Base'), length: 'x :: Base'.length
    });
  });

  test('checks definite assignments in constructor bodies (including branches)', () => {
    expect(runProgram(
      'class C {\n'
      + '  const x :: Int\n'
      + '  constructor(flag) {\n'
      + '    if (flag) { x = 1 } else { x = 2 }\n'
      + '  }\n'
      + '  public get() => x\n'
      + '}\n'
      + '=> new C(true).get() + new C(false).get()'
    ).value).toBe(3n);

    // Failure is located at the assignment's own span.
    const src = 'class C { const x :: Int; constructor() { x = "no" }; public get() => x }\n=> new C()';
    const err = errorOf(src);

    expect(err.message).toBe(
      'p@42+8: The value must be accepted by `Int`; got a value of class `String`.');
    expect(err.span).toEqual({ path: 'p', start: 42, length: 8 });
  });

  test('checks static initializers and static block assignments', () => {
    expect(runProgram(
      'class C {\n'
      + '  static const a :: Int = 10\n'
      + '  static const b :: String\n'
      + '  static { b = "ok" }\n'
      + '  static public pair() => [a, b]\n'
      + '}\n'
      + '=> C.pair()'
    ).getElseNull(0).value).toBe(10n);

    // Static initializer failure is located at the annotation span.
    const initSrc = 'class C { static const a :: Int = "no"; static public get() => a }\n=> C';
    const initErr = errorOf(initSrc);

    expect(initErr.message).toBe(
      'p@28+3: The value must be accepted by `Int`; got a value of class `String`.');
    expect(initErr.span).toEqual({ path: 'p', start: 28, length: 3 });

    // Static block assignment failure is located at the assignment span.
    const blockSrc = 'class C { static const a :: Int; static { a = "no" }; static public get() => a }\n=> C';
    const blockErr = errorOf(blockSrc);

    expect(blockErr.message).toBe(
      'p@42+8: The value must be accepted by `Int`; got a value of class `String`.');
    expect(blockErr.span).toEqual({ path: 'p', start: 42, length: 8 });
  });

  test('skips checking `void` on `?` members and evaluates type before value', () => {
    expect(runProgram(
      'class C {\n'
      + '  const ?a :: Int = void\n'
      + '  const ?b :: Int\n'
      + '  static const ?c :: Int = void\n'
      + '  static const ?d :: Int\n'
      + '  static { d = ?void }\n'
      + '  constructor() { b = ?void }\n'
      + '  public flags() => [a?, b?, class.c?, class.d?]\n'
      + '}\n'
      + '=> new C().flags()'
    ).getElseNull(3).value).toBe(false);

    // Non-predicate value (`42`) does not fail when `void` skips the check,
    // but a `void` or unbound type fails at the type's span even when the
    // value is `void` or throws.
    expect(runProgram(
      'const bad = 42\n'
      + 'class C { const ?x :: bad = void; public has() => x? }\n'
      + '=> new C().has()'
    ).value).toBe(false);

    const voidTypeSrc = 'const ?T = void\nclass C { const ?x :: T = void; public has() => x? }\n=> new C()';
    const voidTypeErr = errorOf(voidTypeSrc);

    expect(voidTypeErr.message).toMatch(/produces `void`/);
    expect(voidTypeErr.span).toEqual({
      path: 'p', start: voidTypeSrc.indexOf(':: T') + 3, length: 1
    });

    const missingBeforeThrow = errorOf(
      'class C { const x :: Missing = throw #my.Boom@1 {}; public get() => x }\n=> new C()');

    expect(missingBeforeThrow.problem?.name).toBe('UnboundVariable');
    expect(missingBeforeThrow.span).toEqual({ path: 'p', start: 21, length: 7 });

    // Non-predicate value (`42`) evaluates cleanly before initializer, so
    // an initializer error fires before `assertAccepts` is attempted.
    const initTag = runProgram(
      'const T = 42\n'
      + 'class C { const x :: T = throw #my.Boom@1 {}; public get() => x }\n'
      + '=> try { new C() } catch (e) { => e.problem.tag }'
    );

    expect(initTag.string).toBe('my.Boom@1');

    // Text-order evaluation: an uninitialized typed member's type is evaluated
    // where its declaration appears in text order (before later initializers
    // and before the constructor body or static block), and a constructor-arg
    // member's type is evaluated and checked at its declaration position.
    expect(runProgram(
      'let log = []\n'
      + 'fn note(x) { log = log.append(x); => x }\n'
      + 'class C {\n'
      + '  const a = note(1)\n'
      + '  const x :: Missing\n'
      + '  const b = note(2)\n'
      + '  constructor() { note(3); x = 1 }\n'
      + '  public all() => [a, x, b]\n'
      + '}\n'
      + 'const err = try { new C() } catch (e) { => e.problem.tag }\n'
      + '=> [err, log.size, log[0]]'
    ).getElseNull(1).value).toBe(1n);

    expect(runProgram(
      'let log = []\n'
      + 'fn note(x) { log = log.append(x); => x }\n'
      + 'class C {\n'
      + '  const a = note(1)\n'
      + '  const x :: Int\n'
      + '  const b = note(2)\n'
      + '  constructor(x) { note(3) }\n'
      + '  public all() => [a, x, b]\n'
      + '}\n'
      + 'const err = try { new C("bad") } catch (e) { => e.problem.tag }\n'
      + '=> [err, log.size, log[0]]'
    ).getElseNull(1).value).toBe(1n);

    // `void` type fails at the declaration position before the constructor
    // body (or static block) throws.
    const ctorVoidTypeSrc =
      'const ?T = void\n'
      + 'class C { const x :: T; constructor() { throw #my.Boom@1 {} }; public get() => x }\n'
      + '=> new C()';
    const ctorVoidTypeErr = errorOf(ctorVoidTypeSrc);

    expect(ctorVoidTypeErr.message).toMatch(/produces `void`/);
    expect(ctorVoidTypeErr.span).toEqual({
      path: 'p', start: ctorVoidTypeSrc.indexOf(':: T') + 3, length: 1
    });

    const staticVoidTypeSrc =
      'const ?T = void\n'
      + 'class C { static const x :: T; static { throw #my.Boom@1 {} }; static public get() => x }\n'
      + '=> C';
    const staticVoidTypeErr = errorOf(staticVoidTypeSrc);

    expect(staticVoidTypeErr.message).toMatch(/produces `void`/);
    expect(staticVoidTypeErr.span).toEqual({
      path: 'p', start: staticVoidTypeSrc.indexOf(':: T') + 3, length: 1
    });

    // All uninitialized members' types evaluate before the constructor body
    // or static block runs any statements.
    expect(runProgram(
      'let log = []\n'
      + 'fn note(x) { log = log.append(x); => x }\n'
      + 'class C {\n'
      + '  const a :: Int\n'
      + '  const b :: Missing\n'
      + '  constructor() { a = note(1); b = note(2) }\n'
      + '  public pair() => [a, b]\n'
      + '}\n'
      + 'const err = try { new C() } catch (e) { => e.problem.tag }\n'
      + '=> [err, log.size]'
    ).getElseNull(1).value).toBe(0n);

    expect(runProgram(
      'let log = []\n'
      + 'fn note(x) { log = log.append(x); => x }\n'
      + 'const err = try {\n'
      + '  unused const c = (class D {\n'
      + '    static const a = note(10)\n'
      + '    static const x :: Missing\n'
      + '    static const b = note(20)\n'
      + '    static { note(30); x = 1 }\n'
      + '    static public all() => [a, x, b]\n'
      + '  })\n'
      + '} catch (e) { => e.problem.tag }\n'
      + '=> [err, log.size, log[0]]'
    ).getElseNull(1).value).toBe(1n);

    // Non-predicate value (`42`) stored in a static-block hidden slot does not
    // fail when `void` skips the check on a `?` static member.
    expect(runProgram(
      'const bad = 42\n'
      + 'class C { static const ?x :: bad; static { x = ?void }; static public has() => x? }\n'
      + '=> C.has()'
    ).value).toBe(false);
  });

  test('calls user-defined `.assertAccepts()` without wrapping', () => {
    const pred =
      'class Positive {\n'
      + '  public assertAccepts(x) {\n'
      + '    Int.assertAccepts(x)\n'
      + '    if (x <= 0) { throw #my.NotPositive@1 { got: x } }\n'
      + '  }\n'
      + '}\n'
      + 'const positive = new Positive()\n';

    expect(runProgram(
      `${pred}class C { const x :: positive = 9; public get() => x }\n=> new C().get()`
    ).value).toBe(9n);

    const caught = runProgram(
      `${pred}class C { const x :: positive; constructor(x) {}; public get() => x }\n`
      + '=> try { new C(-3) } catch (e) { => [e.problem.tag, e.problem.payload[@got]] }'
    );

    expect(caught.getElseNull(0).string).toBe('my.NotPositive@1');
    expect(caught.getElseNull(1).value).toBe(-3n);
  });

  test('checks superclass `const` members when constructing a subclass', () => {
    const base =
      'class Base {\n'
      + '  const x :: Int\n'
      + '  constructor(x) {}\n'
      + '  public getX() => x\n'
      + '}\n'
      + 'class Sub extends Base {\n'
      + '  const y :: String\n'
      + '  constructor(a, y) { super(a) }\n'
      + '  public pair() => [this.getX(), y]\n'
      + '}\n';

    expect(runProgram(`${base}=> new Sub(5, "ok").pair()`).getElseNull(0).value).toBe(5n);
    expect(errorOf(`${base}=> new Sub("bad", "ok")`).message)
      .toMatch(/accepted by `Int`/);
    expect(errorOf(`${base}=> new Sub(5, 99)`).message)
      .toMatch(/accepted by `String`/);
  });

  test('enforces scope, ordering, shadowing, and immutability rules', () => {
    // Earlier member as type (instance and static) works.
    expect(runProgram(
      'class C {\n'
      + '  const T = Int\n'
      + '  const x :: T = 7\n'
      + '  static const ST = String\n'
      + '  static const s :: ST = "ok"\n'
      + '  public get() => [x, class.s]\n'
      + '}\n'
      + '=> new C().get()'
    ).getElseNull(0).value).toBe(7n);

    // Earlier initializer available to a later constructor-body assignment,
    // a later constructor-arg member, and a later static-block assignment.
    expect(runProgram(
      'class C {\n'
      + '  const T = Int\n'
      + '  const x :: T\n'
      + '  constructor() { x = 8 }\n'
      + '  public get() => x\n'
      + '}\n'
      + '=> new C().get()'
    ).value).toBe(8n);

    expect(runProgram(
      'class C {\n'
      + '  const T = Int\n'
      + '  const x :: T\n'
      + '  constructor(x) {}\n'
      + '  public get() => [T, x]\n'
      + '}\n'
      + '=> new C(9).get()[1]'
    ).value).toBe(9n);

    expect(runProgram(
      'class C {\n'
      + '  static const T = Int\n'
      + '  static const x :: T\n'
      + '  static { x = 10 }\n'
      + '  static public get() => [T, x]\n'
      + '}\n'
      + '=> C.get()[1]'
    ).value).toBe(10n);

    // Constructor argument or constructor-local `const` does NOT shadow the
    // member's type in the enclosing scope.
    expect(runProgram(
      'const T = Int\n'
      + 'class C {\n'
      + '  const x :: T\n'
      + '  constructor(T) {\n'
      + '    x = T\n'
      + '  }\n'
      + '  public get() => x\n'
      + '}\n'
      + '=> new C(11).get()'
    ).value).toBe(11n);

    expect(errorOf(
      'const T = Int\n'
      + 'class C {\n'
      + '  const x :: T\n'
      + '  constructor() {\n'
      + '    const T = String\n'
      + '    unused const s :: T = "ok"\n'
      + '    x = "no"\n'
      + '  }\n'
      + '  public get() => x\n'
      + '}\n'
      + '=> new C()'
    ).message).toMatch(/accepted by `Int`/);

    // Later member, own name, constructor-assigned ivar, static-block-assigned
    // static var, helper function, member class, and wrong-side references are
    // all rejected.
    /** @type {ReadonlyArray<[string, RegExp]>} */
    const badScopeCases = [
      ['class C { const x :: T = 1; const T = Int; public get() => x }\n=> C',
        /Cannot use instance variable `T` before it is assigned\./],
      ['class C { const x :: T; const T = Int; constructor(x) {}; public get() => [T, x] }\n=> C',
        /Cannot use instance variable `T` before it is assigned\./],
      ['class C { const x :: T; const T = Int; constructor() { x = 1 }; public get() => [T, x] }\n=> C',
        /Cannot use instance variable `T` before it is assigned\./],
      ['class C { const T; const x :: T; constructor() { T = Int; x = 1 }; public get() => [T, x] }\n=> C',
        /Cannot use instance variable `T` before it is assigned\./],
      ['class C { const T; const x :: T; constructor(T) { x = 1 }; public get() => [T, x] }\n=> C',
        /Cannot use instance variable `T` in a type annotation: only the constructor assigns it\./],
      ['class C { const x :: x = 1; public get() => x }\n=> C',
        /Cannot use instance variable `x` before it is assigned\./],
      ['class C { const x :: h = 1; fn h() => Int; public get() => x }\n=> C',
        /Cannot use helper function `h` before every instance variable is assigned\./],
      ['class C { class Inner {}; const x :: Inner = 1; public get() => [Inner, x] }\n=> C',
        /Cannot use member class `Inner` before every instance variable is assigned\./],
      ['class C { static const T = Int; const x :: T = 1; public get() => [class.T, x] }\n=> C',
        /Cannot use static variable `T` outside the class's static code\./],
      ['class C { const T = Int; static const x :: T = 1; public get() => [T, class.x] }\n=> C',
        /Cannot use instance variable `T` in the class's static code\./],
      ['class C { static const x :: T = 1; static const T = Int; static public get() => x }\n=> C',
        /Cannot use static variable `T` before it is assigned\./],
      ['class C { static const x :: T; static const T = Int; static { x = 1 }; static public get() => [T, x] }\n=> C',
        /Cannot use static variable `T` before it is assigned\./],
      ['class C { static const T; static const x :: T; static { T = Int; x = 1 }; static public get() => [T, x] }\n=> C',
        /Cannot use static variable `T` before it is assigned\./],
      ['class C { static const x :: x = 1; static public get() => x }\n=> C',
        /Cannot use static variable `x` before it is assigned\./],
      ['class Outer { class Inner { static const x :: a = 1; static public get() => x }; const a = Int; public get() => [Inner, a] }\n=> Outer',
        /Cannot use instance variable `a` before it is assigned\./],
      ['const T = class C { const x :: T = 1; public get() => x }\n=> T',
        /Cannot use `T` in its own declaration\./]
    ];

    for (const [src, pattern] of badScopeCases) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(pattern);
    }

    // `let` bindings (outer, instance, static — including when constructor
    // throws unconditionally) are rejected as `MutableType`.
    for (const src of [
      'let T = Int\nclass C { const x :: T = 1; public get() => x }\n=> C',
      'let T = Int\nclass C { const x :: T; constructor() { throw #my.Boom@1 {} }; public get() => x }\n=> C',
      'class C { let T = Int; const x :: T = 1; public get() => [T, x] }\n=> C',
      'class C { static let T = Int; static const x :: T = 1; static public get() => [T, x] }\n=> C'
    ]) {
      const err = errorOf(src);

      expect(err.problem?.name).toBe('MutableType');
      expect(err.catalogMessage)
        .toBe('Cannot use `T` as a type: it is a `let` variable.');
    }
  });

  test('rejects `:: void`, `let` members, reserved words, and line breaks', () => {
    for (const src of [
      'class C { const x :: void = 1 }\n=> C',
      'class C { const ?x :: void = void }\n=> C',
      'class C { static const x :: void = 1 }\n=> C',
      'class C { static const ?x :: void }\n=> C'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot use `void` as a declaration type.');
    }

    for (const src of [
      'class C { let x :: Int = 1 }\n=> C',
      'class C { let ?x :: Int }\n=> C',
      'class C { static let x :: Int = 1 }\n=> C',
      'class C { static let ?x :: Int }\n=> C'
    ]) {
      expect(() => FlanParser.parseProgram(src, 'p')).toThrow(FlanSyntaxError);
      expect(() => FlanParser.parseProgram(src, 'p'))
        .toThrow('Cannot put a type on a class variable yet.');
    }

    expect(() => FlanParser.parseProgram('class C { const x :: this = 1 }\n=> C', 'p'))
      .toThrow('Cannot use `this` as a name: it is a reserved word.');
    expect(() => FlanParser.parseProgram('class C { const x\n:: Int = 1 }\n=> C', 'p'))
      .toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseProgram('class C { const x ::\nInt = 1 }\n=> C', 'p'))
      .toThrow(FlanSyntaxError);
  });

  test('integrates with `UnusedBindings`, `FreeVariables`, docs, and AST round-trip', () => {
    // `UnusedBindings` marks `T` used when referenced only in a member's
    // `:: T`.
    expect(() => FlanParser.parseProgram(
      'const T = Int\nclass C { const x :: T = 1; public get() => x }\n=> C',
      'p'
    )).not.toThrow();

    // `FreeVariables` includes `T` from `ClassVar.type`.
    const cls = FlanParser.parseExpression(
      '(class { unused const x :: T = 1; unused static const s :: ST = 2 })');

    expect(FreeVariables.of(cls)).toEqual(['Object', 'T', 'ST']);

    // Doc comment + `unused` + FVAL1 round-trip.
    const ast = FlanParser.parseProgram(
      'class C {\n  ---\n  Count.\n  ---\n  unused const x :: Int = 42\n}\n=> C',
      'p', { docs: true });
    const text  = Fval1Stringifier.stringify(ast, Fval1Stringifier.COMPACT);
    const round = FlanAst.programFromValue(Fval1Parser.parseOne(text));

    expect(round.equals(ast)).toBe(true);

    const body = /** @type {Block} */ (round.body);
    const node = /** @type {Class} */ (body.funcs[0]);
    const v    = /** @type {ClassVar} */ (node.instanceVars[0]);

    expect(v.type).toBeInstanceOf(VarRef);
    expect(v.type?.name).toBe('Int');
    expect(v.doc).toBe('Count.\n');
    expect(v.unused).toBe(true);
  });
});
