import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProgramValues } from './ProgramValues.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */
/**
 * @typedef {{ kind: string, name: string, key: string, guard: ?string }}
 *   Argument A declared argument: its kind (`required`, `optional`, `rest`,
 *   `keyword`, `optional keyword`, or `keyword rest`), its name, the key it is
 *   passed by, and its guard.
 */

/**
 * Generator of programs which declare functions and call them: argument lists
 * of every form, with guards, result guards, and bodies of every form, called
 * with arguments which mostly fit; closures over variables; recursion, to less
 * than the depth which the manual guarantees; and functions as values.
 */
export class FunctionGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('functions',
      'programs which declare functions of every form, and call them');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return FunctionGenerator.#FIXED.map((text) =>
      this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT));
  }

  /** @override */
  _impl_seeded(random) {
    const text = random.chance(0.6)
      ? FunctionGenerator.#declaration(random)
      : FunctionGenerator.#template(random);

    return this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The guards of arguments and results, but for
   * `Class`, which a program has to import.
   */
  static #GUARDS = Object.freeze([
    ...ProgramValues.CLASS_NAMES.filter((name) => name !== 'Class'), 'Any',
    'Function', 'Object', 'Value'
  ]);

  /** @type {ReadonlyArray<string>} The fixed programs. */
  static #FIXED = Object.freeze([
    'fn f() => 1\nfn g() => 1\n=> [f == f, f == g, f :==: f, f != g]',
    'fn f() => 1\nfn g() => 1\n=> f < g',
    'fn f() => 1\n=> [f, f.name, f.class, f instanceof Function]',
    'const f = fn () => 1\n=> [f, f.name]',
    'fn f(x) => x\n=> [f(f)(1), (f)(2), [f][0](3), { g: f }.g]',
    'fn f(x) => x\n=> f(*#.f(1))',
    'fn f(a, b) => [a, b]\n=> f(1)',
    'fn f(a) => a\n=> f(1, 2, 3)',
    'fn f(:k) => k\n=> f()',
    'fn f(:k) => k\n=> f(k: 1, j: 2)',
    'fn f() :: void => 1\n=> f()',
    'fn f() { return 1 }\nfn g() :: void { return 1 }\n=> [f(), g()]',
    'fn f(a, a) => a\n=> f(1, 2)',
    'fn f(...r, b) => [r, b]\n=> f()',
    'fn f(?a, b) => [a, b]\n=> f()',
    'fn f(:k, a) => [k, a]\n=> f()',
    'fn f(k: a, k: b) => [a, b]\n=> f()',
    'let ?v\nfn get() => ?v\nfn put(x) { v = x }\nput(1)\n=> get()',
    'let x = 1\nfn set(v) { x = v }\nconst r = { let x = 50; set(9); x += 1; => x }\n=> [r, x]'
  ]);

  /**
   * @type {ReadonlyArray<string>} Programs with places to fill in: `VALUE`
   * with a value, `GUARD` with a guard, `DEPTH` with a depth of recursion, and
   * `OP` with a binary operator.
   */
  static #TEMPLATES = Object.freeze([
    'let n = VALUE\nfn inc() { n += 1; => n }\n=> [inc(), inc(), n]',
    'fn mk(start) { let c = start; => [fn () { c += 1; => c }, fn () => c] }\nconst p = mk(VALUE)\nconst q = mk(100)\n=> [p[0](), p[0](), q[0](), p[1](), q[1]()]',
    'fn outer(a) { fn inner(b) => [a, b]; => inner }\nconst g = outer(VALUE)\n=> [g(1), g(VALUE), outer(3)(4)]',
    'fn adder(n :: Int) => fn (m :: Int) :: Int => n + m\n=> [adder(1)(2), adder(VALUE)(3)]',
    'let total = 0\nfn add(n :: Int) :: void { if (n <= 0) { return }; total += n }\nadd(3); add(-1); add(VALUE)\n=> total',
    'fn fact(n) => (n <= 1) ? 1 : n * fact(n - 1)\n=> fact(DEPTH)',
    'fn even(n) => (n == 0) ? true : odd(n - 1)\nfn odd(n) => (n == 0) ? false : even(n - 1)\n=> [even(DEPTH), odd(DEPTH)]',
    'fn down(n :: Int) :: Int => (n == 0) ? VALUE : down(n - 1) + 1\n=> down(DEPTH)',
    'const f = fn () => 1\n=> f as GUARD',
    'fn f(x) => x\n=> f OP VALUE',
    'fn f(a :: GUARD) => a\n=> f(VALUE)',
    'fn f(a) :: GUARD => a\n=> f(VALUE)',
    'fn f(a) :: ?GUARD => ?a\n=> f(VALUE) ?? @none',
    'fn f(x) => x OP VALUE\n=> f(VALUE)',
    'fn f() => [VALUE][@x]\nfn g() => f()\n=> g()',
    'fn f(x) => x\n=> VALUE(VALUE, f)',
    'fn f(a, ?b) => [a, b ?? 0]\n=> [f(VALUE), f(1, VALUE), f()]'
  ]);

  /** @type {ReadonlyArray<string>} Binary operators. */
  static #OPERATORS = Object.freeze([
    '+', '-', '*', '/', '%', '**', '<', '>=', '==', '!=', '<=>', ':<:', ':==:',
    '??', '&&', '||', '&', '<<'
  ]);

  /**
   * Makes the text of an argument's declaration.
   *
   * @param {Argument} arg The argument.
   * @returns {string} The text.
   */
  static #argumentText({ kind, name, key, guard }) {
    const optional = kind.startsWith('optional') ? '?' : '';
    const named    = (guard === null)
      ? `${optional}${name}`
      : `${name} :: ${optional}${guard}`;

    switch (kind) {
      case 'rest': {
        return `...${named}`;
      }

      case 'keyword rest': {
        return `...: ${named}`;
      }

      case 'keyword':
      case 'optional keyword': {
        return (key === name) ? `:${named}` : `${key}: ${named}`;
      }

      default: {
        return named;
      }
    }
  }

  /**
   * Makes the arguments of a function.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {Array<Argument>} The arguments.
   */
  static #arguments(random) {
    const result = [];
    const add    = (kind, name, key, guards = FunctionGenerator.#GUARDS) => {
      const guard = random.chance(0.35) ? random.pick(guards) : null;
      result.push({ kind, name, key, guard });
    };

    for (const name of ['a', 'b', 'c'].slice(0, random.below(4))) {
      add('required', name, name);
    }

    for (const name of ['d', 'e'].slice(0, random.below(3))) {
      add('optional', name, name);
    }

    if (random.chance(0.25)) {
      add('rest', 'r', 'r', ['Array', 'Int']);
    }

    for (const [name, key] of [['k', 'k'], ['w', 'kk'], ['s', '"a b"'], ['i', 'if']]) {
      if (random.chance(0.25)) {
        add(random.pick(['keyword', 'optional keyword']), name, key);
      }
    }

    if (random.chance(0.2)) {
      add('keyword rest', 'kw', 'kw', ['Record', 'Array']);
    }

    return result;
  }

  /**
   * Makes a function's body.
   *
   * @param {GeneratorRandom} random The source.
   * @param {ReadonlyArray<Argument>} args Its arguments.
   * @returns {string} The body.
   */
  static #body(random, args) {
    const uses = args.map(({ kind, name }) =>
      kind.startsWith('optional') ? `(${name} ?? @none)` : name);
    const all  = `[${uses.join(', ')}]`;
    const one  = uses[0] ?? '0';

    return random.pick([
      `=> ${all}`,
      `{ => ${all} }`,
      `{ return ${all} }`,
      `{ if (${one} == 1) { return @one }; => ${all} }`,
      `=> ?${all}`,
      `{ const t = ${all}; => t }`,
      `{ let t = 0; t += 1; => [t, ${all}] }`,
      `=> (${one} == 0) ? ${all} : ${one}`,
      `{ ${all} }`
    ]);
  }

  /**
   * Makes a call which mostly fits a function's arguments.
   *
   * @param {GeneratorRandom} random The source.
   * @param {ReadonlyArray<Argument>} args The arguments.
   * @returns {string} The call.
   */
  static #call(random, args) {
    const positional = [];
    const keywords   = [];

    for (const { kind, key, guard } of args) {
      const value = () => ProgramValues.pick(random, guard);

      switch (kind) {
        case 'required': {
          if (random.chance(0.95)) {
            positional.push(value());
          }
          break;
        }

        case 'optional': {
          if (random.chance(0.5)) {
            positional.push(random.chance(0.2) ? '?void' : value());
          }
          break;
        }

        case 'rest': {
          for (let i = random.below(3); i > 0; i--) {
            positional.push(value());
          }
          break;
        }

        case 'keyword':
        case 'optional keyword': {
          if (random.chance((kind === 'keyword') ? 0.95 : 0.5)) {
            keywords.push(`${key}: ${value()}`);
          }
          break;
        }

        default: {
          if (random.chance(0.5)) {
            keywords.push('...: { q: 1 }');
          }
        }
      }
    }

    if (random.chance(0.1)) {
      positional.push(ProgramValues.pick(random));
    }

    if (random.chance(0.1)) {
      keywords.push(`zz: ${ProgramValues.pick(random)}`);
    }

    if ((positional.length !== 0) && random.chance(0.2)) {
      const at = random.below(positional.length);
      positional.splice(at, 2, `...[${positional.slice(at, at + 2).join(', ')}]`);
    }

    return `f(${[...positional, ...keywords].join(', ')})`;
  }

  /**
   * Makes a program which declares a function and calls it.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The program.
   */
  static #declaration(random) {
    const args   = FunctionGenerator.#arguments(random);
    const list   = args.map((a) => FunctionGenerator.#argumentText(a)).join(', ');
    const guard  = random.pick(FunctionGenerator.#GUARDS);
    const result = random.pick(
      ['', '', '', '', ' :: Array', ' :: ?Array', ' :: void', ` :: ${guard}`]);
    const body   = FunctionGenerator.#body(random, args);
    const calls  = Array.from({ length: random.inRange(1, 2) },
      () => FunctionGenerator.#call(random, args));

    return random.pick([
      () => `fn f(${list})${result} ${body}\n=> ${calls[0]}`,
      () => `fn f(${list})${result} ${body}\n=> [${calls.join(', ')}]`,
      () => `const f = fn (${list})${result} ${body}\n=> ${calls[0]}`,
      () => `const f = fn named(${list})${result} ${body}\n=> [${calls.join(', ')}, f.name]`
    ])();
  }

  /**
   * Makes a program from a template.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The program.
   */
  static #template(random) {
    return random.pick(FunctionGenerator.#TEMPLATES)
      .replace(/VALUE|GUARD|DEPTH|OP/g, (place) => {
        switch (place) {
          case 'VALUE': return ProgramValues.pick(random);
          case 'GUARD': return random.pick(FunctionGenerator.#GUARDS);
          case 'DEPTH': return String(random.pick([0, 1, 5, 50, 200]));
          default:      return random.pick(FunctionGenerator.#OPERATORS);
        }
      });
  }

  static {
    Object.freeze(this);
  }
}
