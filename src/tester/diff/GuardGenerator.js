import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProgramValues } from './ProgramValues.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs exercising `core:guards` (`arrayOf`, `exact`, `from`,
 * `oneOf`, `union`), guard naming (`name:`, `span:`, function name, neutral
 * names), flattening and deduplication, `.accepts()` and `.assertAccepts()`,
 * guard annotations (`:: G`, `:: ?G`) across declarations, functions, classes,
 * and expressions, custom guard objects, and runtime error cases.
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
    'import { messageOf } from core:errors\nimport { exact, from } from core:guards\nfn isEven(n) => (n instanceof Int) && ((n % 2) == 0)\nconst gs = [exact(1), exact(1, name: "One"), exact(1, span: { path: "x.flan", start: 2, length: 3 }), from(isEven)]\n=> gs.map(fn (-, g) => try { g.assertAccepts("no"); => @ok } catch (e) { => [e.problem.tag, messageOf(e), e.stack] })',
    // Namespace import and annotations on vars, fns, and class members.
    'import guards from core:guards\nconst Mode = guards.oneOf(@a, @b, name: @Mode)\nconst Nums = guards.arrayOf(Int, name: @Nums)\nconst m :: Mode = @a\nlet xs :: ?Nums\nxs = [1, 2]\nfn f(x :: Mode, y :: ?Nums) :: Mode => (y? ? x : @b)\nclass Box { const v :: Mode; let opt :: ?Nums; constructor(v) {}; public read() => [v, opt ?? []] }\n=> [f(m, xs), new Box(@b).read()]',
    // Custom guard class inside `union` and `arrayOf`.
    'import { arrayOf, union } from core:guards\nclass Tag { const t; constructor(t) {}; public accepts(v) => v == t; public assertAccepts(v) :: void { if (v != t) { throw #my.NotTag@1(v) } } }\nconst G = arrayOf(union(new Tag(@a), new Tag(@b)), name: @Tags)\n=> [G.accepts([@a, @b]), G.accepts([@a, @c])]',
    // Runtime and static errors across constructors, spans, `instanceof`, `as`.
    'import { union } from core:guards\n=> union(Int, 42)',
    'import { arrayOf } from core:guards\n=> arrayOf(42)',
    'import { from } from core:guards\n=> from(42)',
    'import { from } from core:guards\n=> from(fn (-) => 1).accepts(0)',
    'import { exact } from core:guards\n=> exact(1, span: { start: -1 })',
    'import { exact } from core:guards\n=> exact(1, span: { bogus: 1 })',
    'import { exact } from core:guards\n=> exact(1, name: 123)',
    'import { oneOf } from core:guards\n=> oneOf()',
    'import { union } from core:guards\n=> union()',
    'import { exact } from core:guards\n=> 1 instanceof exact(1)',
    'import { exact } from core:guards\n=> 1 as exact(1)',
    'import { exact } from core:guards\nlet G = exact(1)\nconst x :: G = 1\n=> x',
    // Non-guard and throwing result guards unwound across `try`/`catch` and
    // `try`/`finally`.
    'import { messageOf } from core:errors\nconst FnG = fn (x) => x\nclass ThrowG { public assertAccepts(v) { throw #test.Boom@1(v) } }\nconst BoomG = new ThrowG()\nlet fin = []\nfn show(f) { => try { => try { => [@ok, f()] } finally { fin = [...fin, @f] } } catch (e) { => [@err, e.problem.tag, messageOf(e), e.stack] } }\n=> [show(fn () => (fn (x) :: FnG => x)(2)), show(fn () => (fn (x) :: BoomG => x)(3)), fin]'
  ]);

  /** @type {ReadonlyArray<string>} Base guard class names. */
  static #BASE_GUARDS = Object.freeze([
    'Int', 'Float', 'Char', 'String', 'Symbol', 'Boolean', 'Null', 'Array',
    'Record', 'Pickle', 'Function', 'Object', 'Value', 'Any'
  ]);

  /** @type {ReadonlyArray<string>} Sample values for testing guards. */
  static #TEST_VALUES = Object.freeze([
    '0', '1', '-2', '1.0', 'nan', '#char("a")', '""', '"hi"', '@a', '@b', 'true', 'false',
    'null', '[]', '[1, 2]', '[1, "a"]', '[1, hole]', '{}', '{ k: 1 }',
    '#T@1(1)'
  ]);

  /**
   * @type {ReadonlyArray<string>} Expressions with a guard check in them, of
   * the value `V` by the guard `G` or `G2`. The function `id` gives its
   * argument, or `void` with none, having noted it.
   */
  static #CHECK_EXPRS = Object.freeze([
    'V :: G', 'V :: ?G', '(V) :: G', 'id(V) :: G', 'id(V) :: ?G', 'id() :: G',
    'id() :: ?G', '(id() :: ?G) ?? id(V)', '(id(V) :: ?G)?', '(V :: G) :: G2',
    'id(V :: G)', 'id(?(id(V) :: ?G))', '[V :: G, V :: G2]', '{ k: V :: G }',
    '[V][0 :: G] :: G2', '`${V :: G}`', '(fn (x) => x :: G)(V)',
    '(fn (x) { x :: G; return [x] })(V)', 'block b { break b V :: G }',
    '(V :: G) == (V :: G2)', '[...[V] :: G]', 'const x :: G = V :: G2; => x',
    'let y = 0; y = V :: G; => y', 'id(V) :: Nope', 'V :: G == V', '!V :: G'
  ]);

  /** @type {ReadonlyArray<string>} Expressions exercising specific mistakes. */
  static #MISTAKE_EXPRS = Object.freeze([
    // Wrong argument counts on constructors and methods.
    'exact()',
    'exact(1, 2)',
    'oneOf()',
    'union()',
    'arrayOf()',
    'arrayOf(Int, String)',
    'from()',
    'from(isSmall, 1)',
    'exact(1).accepts()',
    'exact(1).assertAccepts()',
    'exact(1).accepts(1, 2)',
    // Unknown keywords.
    'exact(1, bogus: 1)',
    'oneOf(1, extra: @x)',
    'union(Int, bogus: true)',
    'arrayOf(Int, extra: 0)',
    'from(isSmall, bogus: "a")',
    'exact(1).accepts(1, extra: 2)',
    // Wrong `name:`.
    'exact(1, name: 7)',
    'union(Int, String, name: [])',
    'arrayOf(Int, name: true)',
    // `span:` wrong in each way (non-record, bad path/start/length, unknown).
    'exact(1, span: 42)',
    'exact(1, span: { path: 123 })',
    'exact(1, span: { start: -1 })',
    'exact(1, span: { start: "a" })',
    'exact(1, span: { length: -2 })',
    'exact(1, span: { length: "a" })',
    'exact(1, span: { extra: 0 })',
    // Non-guard passed to `union` or `arrayOf`.
    'union(Int, 42)',
    'union("nope", Int)',
    'arrayOf(42)',
    'arrayOf({})',
    // Non-callable or bad callback passed to `from`.
    'from(42)',
    'from("hi")',
    'from(fn (-) => 1).accepts(0)',
    'from(fn (-) => "yes").assertAccepts(0)',
    'from(fn () => true).accepts(0)',
    // Guard used with `instanceof` and `as`.
    '1 instanceof exact(1)',
    '[1] instanceof arrayOf(Int)',
    '1 instanceof union(Int, String)',
    '1 as exact(1)',
    '"hi" as oneOf("hi", "lo")',
    '[1] as arrayOf(Int)'
  ]);

  /**
   * Builds optional `name:` and `span:` keyword arguments for a guard call.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Leading-comma keyword arguments, or `''`.
   */
  static #opts(random) {
    const parts = [];
    let hasName = false;
    let hasSpan = false;

    if (random.chance(0.35)) {
      hasName = true;
      parts.push(random.pick([
        'name: @G', 'name: "Named"', 'name: ?void'
      ]));
    }

    if (random.chance(0.35)) {
      hasSpan = true;
      parts.push(random.pick([
        'span: { path: "p.flan", start: 0, length: 5 }',
        'span: { path: "p.flan", start: 2 }',
        'span: { start: 1, length: 4 }',
        'span: { path: "p.flan" }',
        'span: {}',
        'span: { length: 2 }'
      ]));
    }

    if (random.chance(0.08)) {
      const bad = ['bogus: 1'];

      if (!hasName) {
        bad.push('name: 7');
      }

      if (!hasSpan) {
        bad.push(
          'span: 42',
          'span: { path: 1 }',
          'span: { start: -1 }',
          'span: { start: "x" }',
          'span: { length: -1 }',
          'span: { length: "x" }',
          'span: { extra: 0 }'
        );
      }

      parts.push(random.pick(bad));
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
   * Formats an expression or block either directly (uncaught) or wrapped in
   * `show(...)` to compare `messageOf(e)` and `e.stack`.
   *
   * @param {string} expr Expression or block body (after `=>` or `{ ... }`).
   * @param {boolean} uncaught Whether to leave errors uncaught.
   * @param {boolean} isBlock Whether `expr` is a block body rather than an
   *   expression.
   * @returns {string} Statement or expression text.
   */
  static #wrap(expr, uncaught, isBlock = false) {
    const body = isBlock ? `{ ${expr} }` : expr;

    return uncaught ? body : `show(fn () => ${body})`;
  }

  /**
   * Builds one seeded program constructing and testing `core:guards`.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} Program text.
   */
  static #program(random) {
    const uncaught = random.chance(0.5);
    const g1       = GuardGenerator.#guardExpr(random, 0);
    const g2       = GuardGenerator.#guardExpr(random, 0);
    const v1       = random.chance(0.3)
      ? ProgramValues.pick(random)
      : random.pick(GuardGenerator.#TEST_VALUES);
    const v2       = random.pick(GuardGenerator.#TEST_VALUES);
    const mode     = random.pick([
      'methods', 'fn', 'resultGuardError', 'vars', 'class', 'checks', 'checks',
      'identity', 'ops', 'mistake', 'mistake'
    ]);
    let body;

    if (mode === 'methods') {
      const r1 = GuardGenerator.#wrap(`G.accepts(${v1})`, uncaught);
      const r2 = GuardGenerator.#wrap(
        `G.assertAccepts(${v2}); => @ok`, uncaught, true);

      body = `const G = ${g1}\nconst r1 = ${r1}\nconst r2 = ${r2}\n=> [G.name, r1, r2]`;
    } else if (mode === 'fn') {
      const opt = random.chance(0.4) ? '?' : '';
      const a   = GuardGenerator.#wrap(`check(${v1}) ?? @void`, uncaught);
      const b   = GuardGenerator.#wrap(`check(${v2}) ?? @void`, uncaught);

      body = `const G1 = ${g1}\nconst G2 = ${g2}\n`
        + `fn check(x :: ${opt}G1) :: ${opt}G2 => x\n`
        + `const a = ${a}\nconst b = ${b}\n=> [a, b]`;
    } else if (mode === 'resultGuardError') {
      const badKind = random.pick(['fn', 'int', 'noAssert', 'throw', 'void']);
      const useFin  = random.chance(0.5);
      const byRet   = random.chance(0.5);
      let decl;
      let fnDef;

      if (badKind === 'fn') {
        decl  = 'const BadG = fn (x) => x';
        fnDef = byRet
          ? 'fn f(x) :: BadG { return x }'
          : 'fn f(x) :: BadG => x';
      } else if (badKind === 'int') {
        decl  = 'const BadG = 42';
        fnDef = byRet
          ? 'fn f(x) :: BadG { return x }'
          : 'fn f(x) :: BadG => x';
      } else if (badKind === 'noAssert') {
        decl  = 'class NoAssert {}\nconst BadG = new NoAssert()';
        fnDef = byRet
          ? 'fn f(x) :: BadG { return x }'
          : 'fn f(x) :: BadG => x';
      } else if (badKind === 'throw') {
        decl  = 'class ThrowG { public assertAccepts(v) { throw #test.Boom@1(v) } }\n'
          + 'const BadG = new ThrowG()';
        fnDef = byRet
          ? 'fn f(x) :: BadG { return x }'
          : 'fn f(x) :: BadG => x';
      } else {
        decl  = 'const BadG = Int';
        fnDef = byRet
          ? 'fn f(?x) :: BadG { return ?x }'
          : 'fn f(?x) :: BadG => ?x';
      }

      const callExpr = (badKind === 'void') ? 'f()' : `f(${v1})`;

      if (useFin) {
        const inner = `=> try { => ${callExpr} } finally { fin = [...fin, @ran] }`;
        const run   = GuardGenerator.#wrap(inner, uncaught, true);

        body = `${decl}\n${fnDef}\nlet fin = []\nconst r = ${run}\n=> [r, fin]`;
      } else {
        const run = GuardGenerator.#wrap(callExpr, uncaught);

        body = `${decl}\n${fnDef}\n=> ${run}`;
      }
    } else if (mode === 'vars') {
      const a = GuardGenerator.#wrap(
        `const x :: G = ${v1}; => x`, uncaught, true);
      const b = GuardGenerator.#wrap(
        `let y :: ?G; y = ${v2}; => y ?? @void`, uncaught, true);

      body = `const G = ${g1}\nconst a = ${a}\nconst b = ${b}\n=> [a, b]`;
    } else if (mode === 'class') {
      const a = GuardGenerator.#wrap(`new Holder(${v1}).get()`, uncaught);
      const b = GuardGenerator.#wrap(`Holder.set(${v2}) ?? @void`, uncaught);

      body = `const G = ${g1}\n`
        + 'class Holder {\n'
        + '  const x :: G\n'
        + '  static let s :: ?G\n'
        + '  constructor(x) {}\n'
        + '  public get() :: G => x\n'
        + '  static public set(v) { s = v; => ?s }\n'
        + '}\n'
        + `const a = ${a}\nconst b = ${b}\n=> [a, b]`;
    } else if (mode === 'checks') {
      const check = (/** @type {string} */ value) => {
        const expr = random.pick(GuardGenerator.#CHECK_EXPRS)
          .replaceAll('V', () => value);

        return GuardGenerator.#wrap(
          expr, uncaught, /^(const|let) /.test(expr));
      };
      const guard = random.chance(0.2)
        ? 'new (class { public accepts(-) => true; public assertAccepts(v) { note(v) } })()'
        : g2;

      body = `const G = ${g1}\nconst G2 = ${guard}\nlet noted = []\n`
        + 'fn note(?x) { noted = [...noted, ?x] }\n'
        + 'fn id(?x) { note(?x); return ?x }\n'
        + `const ?a = ${check(v1)}\nconst ?b = ${check(v2)}\n`
        + '=> [G?, G2?, ?a, ?b, noted]';
    } else if (mode === 'identity') {
      body = `const G1 = ${g1}\nconst G2 = ${g2}\n`
        + 'const U = union(G1, G2)\n'
        + 'const Udup = union(G1, G2, G1)\n'
        + `=> [G1.name, G2.name, U.name, U == Udup, U.accepts(${v1}), U.accepts(${v2})]`;
    } else if (mode === 'ops') {
      const a = GuardGenerator.#wrap(`${v1} instanceof G`, uncaught);
      const b = GuardGenerator.#wrap(`${v2} as G`, uncaught);

      body = `const G = ${g1}\nconst a = ${a}\nconst b = ${b}\n=> [a, b]`;
    } else {
      // `mistake`: targeted invalid guard calls, spans, `instanceof`/`as`,
      // and declaration/annotation errors.
      const sub = random.below(10);

      if (sub === 0) {
        body = `let G = ${g1}\nconst x :: G = ${v1}\n=> x`;
      } else if (sub === 1) {
        body = `const G = 42\nconst x :: G = ${v1}\n=> x`;
      } else {
        const expr = random.pick(GuardGenerator.#MISTAKE_EXPRS);

        body = `=> ${GuardGenerator.#wrap(expr, uncaught)}`;
      }
    }

    const usedImports = ['arrayOf', 'exact', 'from', 'oneOf', 'union']
      .filter((name) => new RegExp(`\\b${name}\\(`).test(body));
    const preamble    = [];

    if (/\bshow\(/.test(body)) {
      preamble.push('import { messageOf } from core:errors');
    }

    if (usedImports.length > 0) {
      preamble.push(`import { ${usedImports.join(', ')} } from core:guards`);
    }

    if (/\bshow\(/.test(body)) {
      preamble.push(
        'fn show(f) => try { => f() ?? @void } catch (e) {\n'
        + '  => [e.problem.tag, messageOf(e), e.stack]\n'
        + '}'
      );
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
