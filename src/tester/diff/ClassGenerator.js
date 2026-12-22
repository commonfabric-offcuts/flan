import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProgramValues } from './ProgramValues.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs which define user-defined classes and use them:
 * instance and static variables (optional and guarded), constructors (explicit,
 * implicit `super()`, and pass-through), methods, getters, operators (`op +`,
 * `op -`, `op ()`, `op []`, `op as`, `op as from`), custom guards, private
 * helpers, `extends`, `final`, `super.<name>`, static blocks, `class.<name>`
 * and `class(*msg)`, metaclass surfaces, class readiness, and member classes.
 */
export class ClassGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('classes',
      'programs which define classes, inheritance, statics, and member classes');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return ClassGenerator.#FIXED.map((text) =>
      this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT));
  }

  /** @override */
  _impl_seeded(random) {
    const text = random.chance(0.55)
      ? ClassGenerator.#hierarchy(random)
      : ClassGenerator.#template(random);

    return this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} Guards usable on class variables, arguments,
   * and results.
   */
  static #GUARDS = Object.freeze([
    ...ProgramValues.CLASS_NAMES.filter((name) => name !== 'Class'), 'Any',
    'Function', 'Object', 'Value'
  ]);

  /** @type {ReadonlyArray<string>} Fixed programs covering class edges. */
  static #FIXED = Object.freeze([
    'class Point { const x; const y; constructor(x, y) {}; public "get sum"() => x + y }\nconst p = new Point(2, 3)\n=> [p.sum, p instanceof Point, p.class == Point, Point.superclass == Object]',
    'class Base { const a; constructor(a) {}; public tag() => [@base, a] }\nclass Sub extends Base { const b; constructor(a, b) { super(a) }; public tag() => [@sub, b, super.tag()] }\n=> new Sub(1, 2).tag()',
    'class Base { constructor(x) { if (x == 0) { throw #my.Zero@1 {} } } }\nclass Pass extends Base {}\n=> try { => new Pass(0) } catch (e) { => [e.problem.tag, e.stack.length] }',
    'final class Sealed {}\nunused class Bad extends Sealed {}',
    'class A { final public m() => 1 }\nunused class B extends A { public m() => 2 }',
    'class Counter { static let n = 0; static { n += 1 }; static public next() { n += 1; => n }; public cur() => class.n }\n=> [Counter.next(), new Counter().cur()]',
    'class Base { static const K = 1; static public m() => K }\nclass Sub extends Base { static public m() => super.m() + 10 }\n=> [Base.m(), Sub.m(), Base.class.name, Sub.class.superclass == Base.class]',
    'class Box { const v; constructor(v) {}; static public "op as from"(x) => new Box(x); public "op as"(c) => (c == Int) ? v : ?void; public "get value"() => v }\nconst b = 7 as Box\n=> [b.value, b as Int]',
    'class Callable { static public "op ()"(x, ?y) => (y ?? x) + 1; public "op ()"(x, ?y) => (y ?? x) * 2 }\n=> [Callable(3), new Callable()(4), [1, 2].map(Callable), [1, 2].map(new Callable())]',
    'class Outer { static const S = 10; static class Inner { static public get() => Outer.S }; class Inst { public get() => Outer.S }; static public make() => [Inner.get(), new (new Outer().makeInst())().get()]; public makeInst() => Inst }\n=> Outer.make()',
    'unused class Early { static const T = 1; unused static const S = new Early().f(); public f() => class.T }',
    'unused class Early2 { unused static const S = this.m(); static public m() => 1 }',
    'class Msg { static public greet(x) => `hi ${x}`; public call() => class(*#.greet("world")) }\n=> new Msg().call()',
    'class A { constructor() { return 1 } }',
    'class A { static { return 1 } }',
    'class A { const x = 1; const x = 2 }',
    'class A { class I {}; class I {} }',
    '=> this',
    '=> super.m()',
    '=> class.x'
  ]);

  /**
   * @type {ReadonlyArray<string>} Templates exercising single-feature edges,
   * filled with `VALUE`, `GUARD`, and `OP`.
   */
  static #TEMPLATES = Object.freeze([
    'class Box { const x :: GUARD; constructor(x) {}; public get() => x }\n=> new Box(VALUE).get()',
    'class Box { let ?x :: ?GUARD; constructor(?x) {}; public set(v) { x = v; => ?x } }\nconst b = new Box()\n=> [b.set(VALUE) ?? @none]',
    'class S { static const x :: GUARD = VALUE; static public get() => x }\n=> S.get()',
    'class S { static let x :: GUARD; static { x = VALUE }; static public get() => x }\n=> S.get()',
    'class A { public "op OP"(rhs) => [this, rhs] }\n=> new A() OP VALUE',
    'class A { static public "op OP"(rhs) => [this, rhs] }\n=> A OP VALUE',
    'class A { public "op as"(cls) => (cls == GUARD) ? VALUE : ?void }\n=> new A() as GUARD',
    'class A { static public "op as from"(v) => [v, VALUE] }\n=> VALUE as A',
    'class A { static public "op ()"(x) => [x, VALUE] }\n=> A(VALUE)',
    'class A { public "op []"(k) => [k, VALUE] }\n=> new A()[VALUE]',
    'class G { public accepts(v) => v == VALUE }\nfn f(x :: new G()) => x\n=> f(VALUE)',
    'class G { public assertAccepts(v) :: void { if (v != VALUE) { throw #my.Bad@1 {} } } }\nconst g = new G()\nconst x :: g = VALUE\n=> x',
    'class P { const a = VALUE; public m() => a }\nclass Q extends P { const b = VALUE; public m() => [super.m(), b] }\n=> new Q().m()',
    'class P { static const K = VALUE; static public g() => K }\nclass Q extends P { static const J = VALUE; static public g() => [super.g(), J] }\n=> [P.g(), Q.g()]',
    'class O { const x = VALUE; class I { public get() => x }; public run() => new I().get() }\n=> new O().run()',
    'class O { static const K = VALUE; static class I { static public get() => O.K }; static public run() => I.get() }\n=> O.run()',
    'class O { static const K = VALUE; static fn h(v) => [K, v]; public run() => class.h(VALUE) }\n=> new O().run()',
    'class A { const x = VALUE; public m() => x }\n=> [new A(), A, A.class, new A() instanceof GUARD]',
    'unused class B extends VALUE {}',
    'class A { static public m(x :: GUARD) => x }\n=> A.m(VALUE)',
    'const C = class { const x = VALUE; public get() => x }\n=> [C.name, new C().get()]',
    'class A { static { if (VALUE == 1) { throw #my.Fail@1 {} } }; static public ok() => true }\n=> A.ok()'
  ]);

  /** @type {ReadonlyArray<string>} Overloadable binary operators. */
  static #OPS = Object.freeze(['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>']);

  /** @type {ReadonlyArray<string>} Small value expressions. */
  static #SMALL_VALUES = Object.freeze([
    '0', '1', '2', '-3', '"s"', '@a', 'null', 'true', '[1, 2]', '{ k: 1 }',
    '#T@1(1)'
  ]);

  /**
   * Builds a small expression valid in `ctx` (`'m'` instance method, `'s'`
   * static method, `'c'` constructor, `'t'` top level).
   *
   * @param {GeneratorRandom} random The source.
   * @param {number} depth Current nesting depth.
   * @param {string} ctx Context tag.
   * @returns {string} Expression source.
   */
  static #expr(random, depth, ctx) {
    const choices = [
      () => random.pick(ClassGenerator.#SMALL_VALUES),
      () => 'x0'
    ];

    if (ctx === 'c') {
      choices.push(() => 'p', () => 'b', () => 'n');
    } else if (ctx === 'm') {
      choices.push(
        () => random.pick(['a', 'b', 'n']),
        () => 'p',
        () => 'this.g',
        () => 'class.S',
        () => 'class.sm(1)',
        () => 'class.sh(1)',
        () => 'super.m0(1)',
        () => 'super.g',
        () => 'h0(1)',
        () => 'this'
      );
    } else if (ctx === 's') {
      choices.push(
        () => random.pick(['S', 'sn']),
        () => 'p',
        () => 'this.name',
        () => 'super.sm(1)',
        () => 'sh(1)'
      );
    } else {
      choices.push(
        () => random.pick(['o', 'q']),
        () => `${random.pick(['o', 'q'])}.${random.pick(['m0', 'm1', 'nope'])}(1)`,
        () => `${random.pick(['o', 'q'])}.g`,
        () => `${random.pick(['C', 'D'])}.${random.pick(['sm', 'nope'])}(1)`,
        () => `new ${random.pick(['C', 'D'])}(${random.pick(['1', '2', '"bad"'])})`,
        () => `${random.pick(['C', 'D'])}.class.name`
      );
    }

    if (depth < 2) {
      const sub = () => ClassGenerator.#expr(random, depth + 1, ctx);

      choices.push(
        () => `(${sub()} + ${sub()})`,
        () => `(${sub()} == ${sub()})`,
        () => `(${sub()} instanceof ${random.pick(['C', 'D', 'Int', 'Object', 'Any'])})`,
        () => `(${sub()} as ${random.pick(['C', 'D', 'Int', 'String', 'Object'])})`,
        () => `[${sub()}, ${sub()}]`,
        () => `(${sub()} ?? ${sub()})`
      );
    }

    return random.pick(choices)();
  }

  /**
   * Builds a parameter list with `unused` annotations matching `body`.
   *
   * @param {string} head Prefix before `(`.
   * @param {ReadonlyArray<[string, string, string]>} params Parameter tuples
   *   `[prefix, name, suffix]`.
   * @param {string} body Function body (` => ...` or ` { ... }`).
   * @returns {string} Full declaration text.
   */
  static #fnText(head, params, body) {
    const used = new Set(body.match(/[A-Za-z_]\w*/g) ?? []);
    const list = params.map(([pre, name, post]) =>
      `${used.has(name) ? '' : 'unused '}${pre}${name}${post}`);

    return `${head}(${list.join(', ')})${body}`;
  }

  /**
   * Builds one class declaration (`C` or `D extends C`).
   *
   * @param {GeneratorRandom} random The source.
   * @param {string} name Class name.
   * @param {?string} parent Superclass name, or `null`.
   * @returns {string} Class declaration text.
   */
  static #classDecl(random, name, parent) {
    const members  = [];
    const ctorMode = (parent === null)
      ? random.pick(['explicit', 'implicit'])
      : random.pick(['explicit_super', 'implicit_super', 'passthrough']);
    const guard    = () => random.pick(['', '', '', ' :: Int', ' :: ?Int', ' :: Any']);
    const small    = () => random.pick(['1', '2', '3', '5']);

    if (ctorMode === 'passthrough') {
      members.push(`const a${guard()} = ${small()}`);
    } else {
      members.push(`const a${guard()}`);
    }

    members.push(`let b${guard()} = ${small()}`);
    members.push('let n = 0');
    members.push(`static const S${guard()} = ${small()}`);
    members.push(`static let sn = ${small()}`);

    if (random.chance(0.5)) {
      members.push('static { sn += 1 }');
    }

    if (ctorMode === 'explicit_super') {
      const superCall = `super(${random.pick(['p', '1', ''])})`;

      members.push(ClassGenerator.#fnText('constructor', [['', 'p', '']],
        ` { a = ${random.pick(['p', '1'])}; ${superCall} }`));
    } else if (ctorMode !== 'passthrough') {
      members.push(ClassGenerator.#fnText('constructor', [['', 'p', '']],
        ` { a = ${random.pick(['p', '1'])} }`));
    }

    const mBody = () => ` => ${ClassGenerator.#expr(random, 0, 'm')}`;
    const sBody = () => ` => ${ClassGenerator.#expr(random, 0, 's')}`;

    if (parent === null) {
      const fin = random.chance(0.2) ? 'final ' : '';

      members.push(ClassGenerator.#fnText(`${fin}public m0`, [['', 'p', '']],
        mBody()));
      members.push(ClassGenerator.#fnText('public m1', [['', 'p', '']], mBody()));
      members.push(ClassGenerator.#fnText('static public sm', [['', 'p', '']],
        sBody()));
    } else {
      if (random.chance(0.75)) {
        members.push(ClassGenerator.#fnText('public m1', [['', 'p', '']],
          mBody()));
      }

      if (random.chance(0.75)) {
        members.push(ClassGenerator.#fnText('static public sm', [['', 'p', '']],
          sBody()));
      }
    }

    members.push(ClassGenerator.#fnText('public "get g"', [], mBody()));
    members.push(ClassGenerator.#fnText('fn h0', [['', 'p', '']], mBody()));
    members.push(ClassGenerator.#fnText('static fn sh', [['', 'p', '']],
      sBody()));

    if (random.chance(0.3)) {
      members.push(ClassGenerator.#fnText('public "op +"', [['', 'p', '']],
        ' => a + p'));
    }

    if (random.chance(0.25)) {
      members.push(ClassGenerator.#fnText('static public "op as from"',
        [['', 'p', '']], ' => [this.name, p]'));
    }

    if (random.chance(0.35)) {
      members.push(`class Inner { public read() => [a, ${name}.S] }`);
      members.push('public inner() => new Inner().read()');
    }

    if (random.chance(0.35)) {
      members.push(`static class SInner { static public read() => ${name}.S }`);
      members.push('static public sinner() => SInner.read()');
    }

    members.push('public zz() => [a, b, n, h0(0), class.S, class.sn, class.sh(0)]');

    const isFinal = (parent !== null) && random.chance(0.25);
    const prefix  = isFinal ? 'final ' : '';
    const ext     = (parent === null) ? '' : ` extends ${parent}`;

    return `${prefix}class ${name}${ext} {\n  ${members.join('\n  ')}\n}`;
  }

  /**
   * Builds a multi-class hierarchy program with static and instance members.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program source.
   */
  static #hierarchy(random) {
    const lines = [
      'const x0 = 7',
      ClassGenerator.#classDecl(random, 'C', null),
      ClassGenerator.#classDecl(random, 'D', 'C')
    ];

    lines.push('const o = try { => new C(1) } catch (e) { => e.problem.tag }');
    lines.push('const q = try { => new D(2) } catch (e) { => e.problem.tag }');

    const probes = [
      'o.m0(1)', 'q.m1(2)', 'o.g', 'q.g', 'C.sm(1)', 'D.sm(2)',
      'o.zz()', 'q.zz()', 'C.class.name', 'D.class.superclass == C.class',
      'q instanceof C', '1 as D', 'o + 3', 'q.inner()', 'D.sinner()'
    ];

    for (let i = 0; i < 4; i++) {
      const probe = random.pick(probes);

      lines.push(`stdout.printStr(\`\${try { => ${probe} } catch (e) { => e.problem.tag }}\\n\`)`);
    }

    if (random.chance(0.45)) {
      lines.push(`=> ${ClassGenerator.#expr(random, 0, 't')}`);
    } else {
      lines.push('=> [C.name, D.name, D.superclass == C, o, q, x0]');
    }

    return `${lines.join('\n')}\n`;
  }

  /**
   * Builds one program from {@link #TEMPLATES}.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program source.
   */
  static #template(random) {
    const text = random.pick(ClassGenerator.#TEMPLATES).replace(
      /\b(?:VALUE|GUARD|OP)\b/g,
      (word) => {
        switch (word) {
          case 'GUARD': return random.pick(ClassGenerator.#GUARDS);
          case 'OP':    return random.pick(ClassGenerator.#OPS);
          default:      return ProgramValues.pick(random);
        }
      });

    return `${text}\n`;
  }

  static {
    Object.freeze(this);
  }
}
