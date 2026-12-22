import { BaseGenerator } from './BaseGenerator.js';
import { CallGenerator } from './CallGenerator.js';
import { CollectionGenerator } from './CollectionGenerator.js';
import { ControlGenerator } from './ControlGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { FunctionGenerator } from './FunctionGenerator.js';

/**
 * Generator of programs which mostly do not parse, so that the errors, and
 * where they are located, are compared: each a program of another generator
 * with one of its tokens left out, repeated, or replaced by another.
 */
export class MalformedProgramGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('malformed-programs',
      'programs of the other generators, with one token changed');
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
    const base   = /** @type {CorpusItem} */ (
      random.pick(MalformedProgramGenerator.#GENERATORS)
        .items(random.seed(), 1).at(-1));
    const text   = new TextDecoder().decode(base.bytes);
    const tokens = text.match(MalformedProgramGenerator.#TOKEN_REGEX) ?? [];
    const at     = random.below(tokens.length);

    tokens.splice(at, 1, ...random.pick([
      [],
      [tokens[at], tokens[at]],
      [random.pick(MalformedProgramGenerator.#REPLACEMENTS)]
    ]));

    return this._prot_item('any', tokens.join(''), CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<BaseGenerator>} The generators of the programs. */
  static #GENERATORS = Object.freeze([
    new CallGenerator(), new CollectionGenerator(), new ControlGenerator(),
    new FunctionGenerator()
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

  static {
    Object.freeze(this);
  }
}
