import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs which do things with `char`s: every operator, with a
 * `char` or what might be confused with one on either side; the conversions;
 * the form `#char(...)` with an expression in it; templates; the data formats;
 * hashes; and a `char` where one is not taken. Each program does several, and
 * has the value or the message of the error of each.
 */
export class CharProgramGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('char-programs', 'programs which do things with `char`s');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * A program for each operator, with a `char` on each side of it and each
   * other operand on the other.
   *
   * @override
   */
  _impl_fixed() {
    return CharProgramGenerator.#OPERATORS.map((op) => {
      const expressions = CharProgramGenerator.#OTHERS.flatMap((other) => [
        `#char("b") ${op} ${other}`, `${other} ${op} #char("b")`
      ]);

      return this.#program(expressions);
    });
  }

  /** @override */
  _impl_seeded(random) {
    const expressions = Array.from({ length: random.inRange(1, 6) },
      () => CharProgramGenerator.#expression(random, random.inRange(1, 3)));

    return this.#program(expressions);
  }

  /**
   * Makes the item which evaluates some expressions, each by itself.
   *
   * @param {Array<string>} expressions The expressions.
   * @returns {CorpusItem} The item.
   */
  #program(expressions) {
    const calls = expressions.map((e) => `  attempt(fn () => ?(${e}))`);
    const lines = [
      ...CharProgramGenerator.#PREAMBLE, calls.join(',\n'), ']'
    ];

    return this._prot_item('any', `${lines.join('\n')}\n`,
      CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The lines which each program begins with. */
  static #PREAMBLE = Object.freeze([
    'import { fval1 } from core:dataFormats',
    'import { messageOf } from core:errors',
    'const c = #char("m")',
    'const n = 3',
    'const s = "a\u{1f600}\\u{d83d}"',
    // `#char("ab")` is a syntax error, since what is in it is a literal. A call
    // of this function is not a literal, and so its error is one at run time.
    'fn same(x) => x',
    'fn attempt(f) {',
    '  try {',
    '    return f() ?? @none',
    '  } catch (e) {',
    '    return [e.problem.tag, messageOf(e)]',
    '  }',
    '}',
    '=> [',
    '  [c, n, same(s), fval1.parse("1")],'
  ]);

  /** @type {ReadonlyArray<string>} The binary operators. */
  static #OPERATORS = Object.freeze([
    '+', '-', '*', '/', '%', '**', '<<', '>>', '&', '^', '|',
    '==', '!=', '<', '<=', '>', '>=', '<=>',
    ':==:', ':!=:', ':<:', ':<=:', ':>:', ':>=:', ':<=>:',
    'as', 'instanceof', '??'
  ]);

  /** @type {ReadonlyArray<string>} The `char`s. */
  static #CHARS = Object.freeze([
    'c', '#char("a")', '#char("b")', '#char("B")', '#char(0)',
    '#char("\\n")', '#char("\u{1f600}")', '#char("\\u{d83d}")',
    '#char("\\u{de00}")', '#char("\\u{ffff}")', '#char(0x10ffff)',
    's[0]', 's[1]', 's[2]'
  ]);

  /**
   * @type {ReadonlyArray<string>} What an operator has beside a `char`:
   * another, an `int`, a text, and values of the other classes.
   */
  static #OTHERS = Object.freeze([
    '#char("b")', '#char("c")', '#char(0)', '#char(0x10ffff)', '0', '1', '(-1)',
    '98', '(-98)', '(-99)', '1_114_013', '1_114_014', '(2 ** 100)', '"b"',
    '""', '"bc"', '@b', '1.0', 'true', 'null', '["b"]', '[#char("b")]',
    '{ b: 1 }', '#0x[62]', '#quant(b: 98)', 'Char', 'Int', 'String', 'Symbol',
    'Float', 'Array', 'Value'
  ]);

  /** @type {ReadonlyArray<string>} The `int`s, at the edges of sums. */
  static #INTS = Object.freeze([
    '0', '1', '-1', 'n', '97', '0xd800', '0xffff', '0x10ffff', '0x110000',
    '-0x110000', '2 ** 64', '-(2 ** 64)'
  ]);

  /** @type {ReadonlyArray<string>} The texts, some of one code point. */
  static #TEXTS = Object.freeze([
    's', 's[..0]', 's[1..1]', 's[2..]', '""', '"a"', '"ab"', '"\\u{d83d, de00}"',
    '"\\u{ffff}"', '@a', '@ab', '@"\\u{de00}"'
  ]);

  /**
   * Makes an expression.
   *
   * @param {GeneratorRandom} random The source.
   * @param {number} depth How many more expressions it may have within it.
   * @returns {string} The expression.
   */
  static #expression(random, depth) {
    if (depth === 0) {
      return random.pick([
        ...CharProgramGenerator.#CHARS, ...CharProgramGenerator.#CHARS,
        ...CharProgramGenerator.#INTS, ...CharProgramGenerator.#TEXTS,
        ...CharProgramGenerator.#OTHERS
      ]);
    }

    const next = () =>
      `(${CharProgramGenerator.#expression(random, depth - 1)})`;
    const char = () => random.chance(0.5)
      ? random.pick(CharProgramGenerator.#CHARS)
      : `#char(same(${random.pick([
        next(), random.pick(CharProgramGenerator.#INTS),
        random.pick(CharProgramGenerator.#TEXTS)
      ])}))`;
    const op   = () => random.pick(CharProgramGenerator.#OPERATORS);
    const type = () =>
      random.pick(['Char', 'Int', 'String', 'Symbol', 'Array']);

    return random.pick([
      char,
      () => `${char()} ${random.pick(['+', '-'])} ${next()}`,
      () => `${char()} - ${char()}`,
      () => `${next()} ${op()} ${next()}`,
      () => `${char()} as ${type()} as Char`,
      () => `${next()} as ${type()}`,
      () => `${random.pick(['-', '+', '!', '~'])}(${char()})`,
      () => `(${char()}) :: ${random.pick(['Char', 'String', 'Value', '?Int'])}`,
      () => `intrinsics."infix as"(${next()}, intrinsics.Char)`,
      () => `#char(same(${next()}))`,
      () => `${char()}.${random.pick([
        'class', 'length', 'hash(@fid1)', 'hash(@flan)', 'hash(@sha256)',
        '"op +"(1)', '"op -"()', '"op as"(Int)', '"op =="("a")',
        '"op <=>"(c)', '"op :<=>:"(1)'
      ])}`,
      () => `\`<\${${next()}}|$quote{${char()}}|\${${char()}, minWidth: 3}>\``,
      () => `\`\${[${char()}, ${next()}], array: { sep: "," }}\``,
      () => `\`$${random.pick(['fval1', 'fvj1', 'json', 'debug', 'quote'])}{${next()}}\``,
      () => `fval1.parse(\`$fval1{[${next()}, ${char()}]}\`)`,
      () => `[${next()}, ${char()}] ${random.pick(['==', ':<:', ':<=>:'])}`
        + ` [${next()}, ${char()}]`,
      () => `{ a: ${char()} }[${next()}]`,
      () => `{ (same(${next()})): ${char()} }`,
      () => `s.${random.pick([
        'locate', 'append', 'startsWith', 'endsWith', 'concat', 'split'
      ])}(${char()})`,
      () => `[${char()}, 1, ${next()}].locate(${next()})`,
      () => `[${char()}] as ${random.pick(['String', 'Blob', 'Record'])}`,
      () => `[...s, ${char()}, ...same(${next()})] as String`,
      () => `s.map(fn (i, x) => (i == 1) ? ${next()} : x)`,
      () => `#T@1(${next()})`,
      () => `#.m(${char()}, k: ${next()})`,
      () => `${char()}[0]`
    ])();
  }

  static {
    Object.freeze(this);
  }
}
