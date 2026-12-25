import { BaseGenerator } from './BaseGenerator.js';
import { CallGenerator } from './CallGenerator.js';
import { ClassGenerator } from './ClassGenerator.js';
import { CollectionGenerator } from './CollectionGenerator.js';
import { ControlGenerator } from './ControlGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { FunctionGenerator } from './FunctionGenerator.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs which mostly do not parse, so that the errors, and
 * where they are located, are compared. Each is of one of two kinds:
 *
 * * A program of another generator with one or two of its tokens left out,
 *   repeated, or replaced by another.
 * * The beginning of a form which breaks one of the language's rules, within
 *   that of another, with any tokens after it: so that a program has two errors
 *   in it, and which of them is reported is compared.
 */
export class MalformedProgramGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('malformed-programs',
      'programs of the other generators, changed, and ones with two errors');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return [];
  }

  /** @override */
  _impl_seeded(random) {
    const text = random.chance(0.5)
      ? MalformedProgramGenerator.#changedProgram(random)
      : MalformedProgramGenerator.#twoErrors(random);

    return this._prot_item('any', text, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<BaseGenerator>} The generators of the programs. */
  static #GENERATORS = Object.freeze([
    new CallGenerator(), new ClassGenerator(), new CollectionGenerator(),
    new ControlGenerator(), new FunctionGenerator()
  ]);

  /** @type {RegExp} Matcher for a token, or for a run of whitespace. */
  static #TOKEN_REGEX = /\s+|\w+|"(?:[^"\\\n]|\\.)*"|=>|\.{2,3}|./gsu;

  /** @type {ReadonlyArray<string>} What may replace a token. */
  static #REPLACEMENTS = Object.freeze([
    '(', ')', '[', ']', '{', '}', ',', ';', ':', '::', '?', '??', '=>', '=',
    '.', '..', '...', '#', '@', '$', '`', '"', '\\', '\n', '//', '/*', '-',
    '!', '&&', '0', '1.5', 'x', 'fn', 'const', 'let', 'if', 'hole', 'void',
    'class', 'return', '\u00e9', '\u{1f600}', '\u0000', '\u2028'
  ]);

  /** @type {ReadonlyArray<string>} What a form which breaks a rule is in. */
  static #CONTEXTS = Object.freeze([
    '', '', '', 'const a = 1; ', 'let a = 1; const b = ', 'x = ', 'f(', 'f(1, k: ',
    '#.m(', '(', '[', '[0: ', '{ k: ', '`${', 'throw ', 'throw { ',
    'throw { #a@1(1), b: 1, cause: ', 'fn (a) { ', 'fn (a) => ',
    'if (c) { ', 'while (c) { ', '1 + ', 'c ? ', 'c ? 1 : ', 'new F(',
    'class C { const x = ', 'class C { constructor(a) { ',
    'class C { public m() => ', 'class C { fn h() { '
  ]);

  /**
   * @type {ReadonlyArray<string>} The beginnings of forms, each of which breaks
   * a rule of its form's, or does once a certain token follows it.
   */
  static #BROKEN_RULES = Object.freeze([
    // A call's arguments, and a message's.
    'f(k: 1, x', 'f(k: 1, (x)', 'f(k: 1, [x]', 'f(k: 1, ...x', 'f(k: 1, ?x',
    'f(k: 1, k: 2', 'f(k: 1, :k', 'f(k: 1, "k": 2', 'f(k: 1, (@k): 2',
    'f(...: x, y', 'x.f(k: 1, k: 2', 'x.f(k: 1, y', 'f(*x, 1', 'f(1, *x',
    '#.m(k: 1, x', '#.m(k: 1, k: 2',

    // A template's hole, and a braced `throw`.
    '`${1, 2', '`${k: 1', '`${...x', '`${1, k: 1, k: 2', '`${1, k: 1, x',
    'throw { cause: x', 'throw { ?x', 'throw { #a@1(1), 2',
    'throw { #a@1(1), b: 2', 'throw { #a@1(1), b: 2, ...: x',
    'throw { #a@1(1), cause: x, cause: y', 'throw { #a@1(1), (x): 1',

    // Literals.
    '[0: 1, 2', '[0: 1, (x)', '[0: 1, ...x', '[0: 1, ?x', '[0: 1, hole',
    '[x: 1', '{ a: 1, a: 2', '{ a: 1, a: 2 }',

    // Declared arguments.
    'fn (a, a', 'fn (a, ...a', 'fn (a, k: a', 'fn (k: a, k: b', 'fn (k: a, b',
    'fn (?a, b', 'fn (...a, b', 'fn (unused k: -', 'fn (?a :: Int',
    'fn (...a :: ?Int', 'fn (a :: ?void',

    // Declarations, and assignments.
    'const a = 1; const a', 'const a = 1; fn a(', 'const a = 1; a = 2',
    'const ?a :: Int', 'let a :: Int', 'undeclared = 1',
    'import { json, json', 'const if',

    // Classes, and `new`.
    'new F(k: 1, k: 2', 'new F(k: 1, x', 'new F', 'new F.x',
    'const a = 1; class a {', 'const a = 1; final class a {', '1 + class {',
    'class A { const x = 1; const x', 'class A { const x = 1; fn x(',
    'class A { fn f() => 1; fn f(', 'class A { const ?x :: Int',
    'class A { constructor() {}; constructor(', 'class A { constructor(a, a',
    'class A { constructor(k: a, b', 'class A { constructor() :: Int',
    'class A { constructor() { return', 'class A { public final m',
    'class A { unused public m',

    // Forms used as operands, and operators.
    '1 + if (c) { => 1 }', '!fn () => 1', '1 ?? block b { break b }',
    'if (c) { => 1 } + 1', '1 == 2 == 3', '1 + 2 ?? 3', '-1 ** 2',

    // A guard check, which mixes with nothing.
    '1 + x :: Int', 'x :: Int + 1', '-x :: Int', 'x? :: Int', 'x :: Int?',
    'x :: Int ? 1 : 2', 'x ? 1 :: Int : 2', 'x ? 1 : 2 :: Int',
    'x :: Int :: Int', 'x :: Int', 'x :: ?Int', 'x ::', 'x :: ?', 'x :: void',
    'x :: ?void', '?x :: Int', 'if (c) { => 1 } :: Int',

    // Results.
    'fn () :: void { return 1', 'fn () :: void { => 1', 'fn () :: void => 1',
    'fn () :: Int { return', 'return 1', 'while (c) { continue 1',
    'try { => 1 }', 'catch', 'else'
  ]);

  /**
   * Makes a program of another generator, with one or two tokens changed.
   *
   * @param {GeneratorRandom} random The random source.
   * @returns {string} The program.
   */
  static #changedProgram(random) {
    const base   = /** @type {CorpusItem} */ (
      random.pick(MalformedProgramGenerator.#GENERATORS)
        .items(random.seed(), 1).at(-1));
    const text   = new TextDecoder().decode(base.bytes);
    const tokens = text.match(MalformedProgramGenerator.#TOKEN_REGEX) ?? [];
    const count  = random.chance(0.25) ? 2 : 1;

    for (let i = 0; (i < count) && (tokens.length > 0); i++) {
      const at = random.below(tokens.length);

      tokens.splice(at, 1, ...random.pick([
        [],
        [tokens[at], tokens[at]],
        [random.pick(MalformedProgramGenerator.#REPLACEMENTS)]
      ]));
    }

    return tokens.join('');
  }

  /**
   * Makes a program which breaks a rule, and then goes on with any tokens.
   *
   * @param {GeneratorRandom} random The random source.
   * @returns {string} The program.
   */
  static #twoErrors(random) {
    const parts = [
      random.pick(MalformedProgramGenerator.#CONTEXTS),
      random.pick(MalformedProgramGenerator.#BROKEN_RULES)
    ];
    const count = random.below(4);

    for (let i = 0; i < count; i++) {
      parts.push(random.pick(['', ' ']),
        random.pick(MalformedProgramGenerator.#REPLACEMENTS));
    }

    return parts.join('');
  }

  static {
    Object.freeze(this);
  }
}
