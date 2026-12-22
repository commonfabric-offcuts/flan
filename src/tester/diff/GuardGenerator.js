import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProgramValues } from './ProgramValues.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs exercising `core:guards` (`arrayOf`, `exact`, `from`,
 * `oneOf`, `union`), guard naming (`name:`, `span:`, function name, neutral
 * names), flattening and deduplication, `.accepts()` and `.assertAccepts()`,
 * guard annotations (`:: G`, `:: ?G`) across declarations, functions, and
 * classes, custom guard objects, and runtime error cases.
 */
export class GuardGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('guards',
      'programs which construct and use `core:guards` and guard annotations');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return GuardGenerator.#FIXED.map((text) =>
      this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT));
  }

  /** @override */
  _impl_seeded(random) {
    const text = GuardGenerator.#program(random);

    return this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} Fixed programs for `core:guards` edges. */
  static #FIXED = Object.freeze([
    // `exact` data-model equality (`:==:`), `.name`, `.accepts`.
    'import { exact } from core:guards\nconst G = exact(1)\nconst A = exact([1, 2], name: @Pair)\n=> [G.name, A.name, G.accepts(1), G.accepts(1.0), A.accepts([1, 2]), A.accepts([1, 3])]',
    // `oneOf` single value vs multi value, dedup, and naming.
    'import { oneOf } from core:guards\nconst Single = oneOf(@a)\nconst Mode = oneOf(@light, @dark, @light, name: @Mode)\n=> [Single.name, Mode.name, Single.accepts(@a), Mode.accepts(@dark), Mode.accepts(@auto)]',
    // `union` flattening, dedup, and identity vs `name:` / `span:`.
    'import { exact, oneOf, union } from core:guards\nconst U1 = union(Int, String)\nconst U2 = union(Int, U1)\nconst U3 = union(Int, String, name: @IS)\nconst U4 = union(oneOf(1, 2), exact(1), exact(3))\n=> [union(Int, Int) == Int, U2 == U1, U3 == U1, U3.name, U4.accepts(2), U4.accepts(3), U4.accepts(4)]',
    // `arrayOf` dense vs sparse vs nested arrays and check order.
    'import { arrayOf, from } from core:guards\nlet seen = []\nconst Track = from(fn (x) { seen = seen.concat([x]); return x instanceof Int })\nconst Ints = arrayOf(Track, name: @Ints)\nconst ok = Ints.accepts([1, "bad", 3])\n=> [ok, seen, Ints.accepts([]), Ints.accepts([1, hole, 2]), Ints.accepts("nope"), arrayOf(arrayOf(Int)).accepts([[1], [2, 3]])]',
    // `from` with named fn, anon fn, callable class, and mutable predicate.
    'import { from } from core:guards\nfn isPos(n) => (n instanceof Int) && (n > 0)\nconst P1 = from(isPos)\nconst P2 = from(fn (n) => n == 0)\nclass Pred { public "op ()"(x) => x == @ok }\nconst P3 = from(new Pred())\nlet lim = 5\nconst Lim = from(fn (n) => (n instanceof Int) && (n <= lim), name: @Lim)\nconst before = Lim.accepts(4)\nlim = 2\n=> [P1.name, P2.name, P3.name, P1.accepts(2), P2.accepts(0), P3.accepts(@ok), before, Lim.accepts(4)]',
    // `span:` naming forms and empty span fallthrough.
    'import { exact, union } from core:guards\nconst S1 = exact(1, span: { path: "a.flan", start: 4, length: 5 })\nconst S2 = exact(1, span: { path: "a.flan", start: 4 })\nconst S3 = exact(1, span: { start: 4, length: 5 })\nconst S4 = exact(1, span: { path: "a.flan" })\nconst S5 = exact(1, span: {})\nconst S6 = union(Int, String, span: { length: 3 })\n=> [S1.name, S2.name, S3.name, S4.name, S5.name, S6.name]',
    // `NotAccepted` errors for named, spanned, fn-named, and anon guards.
    'import { exact, from } from core:guards\nfn isEven(n) => (n instanceof Int) && ((n % 2) == 0)\nconst gs = [exact(1), exact(1, name: "One"), exact(1, span: { path: "x.flan", start: 2, length: 3 }), from(isEven)]\n=> gs.map(fn (-, g) => try { g.assertAccepts("no"); => @ok } catch (e) { => [e.problem.tag, e.problem.payload] })',
    // Namespace import and annotations on vars, fns, and class members.
    'import guards from core:guards\nconst Mode = guards.oneOf(@a, @b, name: @Mode)\nconst Nums = guards.arrayOf(Int, name: @Nums)\nconst m :: Mode = @a\nlet xs :: ?Nums\nxs = [1, 2]\nfn f(x :: Mode, y :: ?Nums) :: Mode => (y? ? x : @b)\nclass Box { const v :: Mode; let opt :: ?Nums; constructor(v) {}; public read() => [v, opt ?? []] }\n=> [f(m, xs), new Box(@b).read()]',
    // Custom guard class inside `union` and `arrayOf`.
    'import { arrayOf, union } from core:guards\nclass Tag { const t; constructor(t) {}; public accepts(v) => v == t; public assertAccepts(v) :: void { if (v != t) { throw #my.NotTag@1(v) } } }\nconst G = arrayOf(union(new Tag(@a), new Tag(@b)), name: @Tags)\n=> [G.accepts([@a, @b]), G.accepts([@a, @c])]',
    // Runtime errors: bad args, non-Boolean predicate, bad spans, let guard.
    'import { union } from core:guards\n=> union(Int, 42)',
    'import { arrayOf } from core:guards\n=> arrayOf(42)',
    'import { from } from core:guards\n=> from(42)',
    'import { from } from core:guards\n=> from(fn (-) => 1).accepts(0)',
    'import { exact } from core:guards\n=> exact(1, span: { start: -1 })',
    'import { exact } from core:guards\n=> exact(1, span: { bogus: 1 })',
    'import { exact } from core:guards\n=> exact(1, name: 123)',
    'import { oneOf } from core:guards\n=> oneOf()',
    'import { union } from core:guards\n=> union()',
    'import { exact } from core:guards\nlet G = exact(1)\nconst x :: G = 1\n=> x'
  ]);

  /** @type {ReadonlyArray<string>} Base guard class names. */
  static #BASE_GUARDS = Object.freeze([
    'Int', 'Float', 'String', 'Symbol', 'Boolean', 'Null', 'Array', 'Record',
    'Pickle', 'Function', 'Object', 'Value', 'Any'
  ]);

  /** @type {ReadonlyArray<string>} Sample values for testing guards. */
  static #TEST_VALUES = Object.freeze([
    '0', '1', '-2', '1.0', 'nan', '""', '"hi"', '@a', '@b', 'true', 'false',
    'null', '[]', '[1, 2]', '[1, "a"]', '[1, hole]', '{}', '{ k: 1 }',
    '#T@1(1)'
  ]);

  /**
   * Builds optional `name:` and `span:` keyword arguments for a guard call.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Leading-comma keyword arguments, or `''`.
   */
  static #opts(random) {
    const parts = [];

    if (random.chance(0.35)) {
      parts.push(random.pick([
        'name: @G', 'name: "Named"', 'name: ?void', 'name: 7'
      ]));
    }

    if (random.chance(0.35)) {
      parts.push(random.pick([
        'span: { path: "p.flan", start: 0, length: 5 }',
        'span: { path: "p.flan", start: 2 }',
        'span: { start: 1, length: 4 }',
        'span: { path: "p.flan" }',
        'span: {}',
        'span: { length: 2 }',
        'span: { start: -1 }',
        'span: { extra: 0 }'
      ]));
    }

    return (parts.length > 0) ? `, ${parts.join(', ')}` : '';
  }

  /**
   * Builds a random guard expression up to `depth`.
   *
   * @param {GeneratorRandom} random The source.
   * @param {number} depth Current nesting depth.
   * @returns {string} Guard expression text.
   */
  static #guardExpr(random, depth) {
    const choices = [
      () => random.pick(GuardGenerator.#BASE_GUARDS),
      () => `exact(${random.pick(GuardGenerator.#TEST_VALUES)}${GuardGenerator.#opts(random)})`,
      () => {
        const count = 1 + random.below(3);
        const vals  = Array.from({ length: count },
          () => random.pick(GuardGenerator.#TEST_VALUES));

        return `oneOf(${vals.join(', ')}${GuardGenerator.#opts(random)})`;
      },
      () => random.pick([
        `from(fn (v) => v instanceof ${random.pick(['Int', 'String', 'Symbol'])}${GuardGenerator.#opts(random)})`,
        `from(isSmall${GuardGenerator.#opts(random)})`,
        `from(fn (v) => v == ${random.pick(['1', '@a', '"hi"'])}${GuardGenerator.#opts(random)})`,
        `from(fn (-) => 1${GuardGenerator.#opts(random)})`
      ])
    ];

    if (depth < 2) {
      choices.push(
        () => `arrayOf(${GuardGenerator.#guardExpr(random, depth + 1)}${GuardGenerator.#opts(random)})`,
        () => {
          const count = 1 + random.below(3);
          const args  = Array.from({ length: count },
            () => GuardGenerator.#guardExpr(random, depth + 1));

          return `union(${args.join(', ')}${GuardGenerator.#opts(random)})`;
        }
      );
    }

    return random.pick(choices)();
  }

  /**
   * Builds one seeded program constructing and testing `core:guards`.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #program(random) {
    const g1   = GuardGenerator.#guardExpr(random, 0);
    const g2   = GuardGenerator.#guardExpr(random, 0);
    const v1   = random.chance(0.3)
      ? ProgramValues.pick(random)
      : random.pick(GuardGenerator.#TEST_VALUES);
    const v2   = random.pick(GuardGenerator.#TEST_VALUES);
    const mode = random.pick(['methods', 'fn', 'vars', 'class', 'identity']);
    let body;

    if (mode === 'methods') {
      body = `const G = ${g1}\n`
        + `const r1 = try { => G.accepts(${v1}) } catch (e) { => e.problem.tag }\n`
        + `const r2 = try { G.assertAccepts(${v2}); => @ok } catch (e) { => [e.problem.tag, e.problem.payload] }\n`
        + '=> [G.name, r1, r2]';
    } else if (mode === 'fn') {
      const opt = random.chance(0.4) ? '?' : '';

      body = `const G1 = ${g1}\nconst G2 = ${g2}\n`
        + `fn check(x :: ${opt}G1) :: ${opt}G2 => x\n`
        + `const a = try { => check(${v1}) ?? @void } catch (e) { => e.problem.tag }\n`
        + `const b = try { => check(${v2}) ?? @void } catch (e) { => e.problem.tag }\n`
        + '=> [a, b]';
    } else if (mode === 'vars') {
      body = `const G = ${g1}\n`
        + `const a = try { const x :: G = ${v1}; => x } catch (e) { => e.problem.tag }\n`
        + `const b = try { let y :: ?G; y = ${v2}; => y ?? @void } catch (e) { => e.problem.tag }\n`
        + '=> [a, b]';
    } else if (mode === 'class') {
      body = `const G = ${g1}\n`
        + 'class Holder {\n'
        + '  const x :: G\n'
        + '  static let s :: ?G\n'
        + '  constructor(x) {}\n'
        + '  public get() :: G => x\n'
        + '  static public set(v) { s = v; => ?s }\n'
        + '}\n'
        + `const a = try { => new Holder(${v1}).get() } catch (e) { => e.problem.tag }\n`
        + `const b = try { => Holder.set(${v2}) ?? @void } catch (e) { => e.problem.tag }\n`
        + '=> [a, b]';
    } else {
      // `identity`: compare union dedup & flattening against direct guards.
      body = `const G1 = ${g1}\nconst G2 = ${g2}\n`
        + 'const U = union(G1, G2)\n'
        + 'const Udup = union(G1, G2, G1)\n'
        + `=> [G1.name, G2.name, U.name, U == Udup, U.accepts(${v1}), U.accepts(${v2})]`;
    }

    const usedImports = ['arrayOf', 'exact', 'from', 'oneOf', 'union']
      .filter((name) => new RegExp(`\\b${name}\\(`).test(body));
    const preamble    = [];

    if (usedImports.length > 0) {
      preamble.push(`import { ${usedImports.join(', ')} } from core:guards`);
    }

    if (/\bisSmall\b/.test(body)) {
      preamble.push('fn isSmall(n) => (n instanceof Int) && (n >= 0) && (n < 5)');
    }

    return (preamble.length > 0) ? `${preamble.join('\n')}\n${body}` : body;
  }

  static {
    Object.freeze(this);
  }
}
