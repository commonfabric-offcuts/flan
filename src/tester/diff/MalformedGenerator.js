import { ArrayGenerator } from './ArrayGenerator.js';
import { BaseGenerator } from './BaseGenerator.js';
import { BlobGenerator } from './BlobGenerator.js';
import { FloatGenerator } from './FloatGenerator.js';
import { HashGenerator } from './HashGenerator.js';
import { InstanceGenerator } from './InstanceGenerator.js';
import { IntGenerator } from './IntGenerator.js';
import { RecordGenerator } from './RecordGenerator.js';
import { ScalarGenerator } from './ScalarGenerator.js';
import { StringGenerator } from './StringGenerator.js';

/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */

/**
 * Generator of malformed texts, so that the builds' errors are compared:
 * each a valid text of another generator (its fixed items meant to be
 * well-formed) truncated at a random point, or with one character replaced
 * by one that matters to the syntax. Such a text is usually, not always, an
 * error, so each item's claim is `any`. It has no fixed items: every item
 * comes from the seed.
 */
export class MalformedGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('malformed',
      'valid texts of the other generators, truncated or with one '
      + 'character replaced');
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
    const text = random.pick(MalformedGenerator.#BASES);
    const at   = random.below(text.length);

    if (random.chance(0.5)) {
      return this._prot_item('any', text.slice(0, at));
    }

    const replacement = random.pick(MalformedGenerator.#REPLACEMENTS);
    return this._prot_item('any',
      `${text.slice(0, at)}${replacement}${text.slice(at + 1)}`);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} What may replace a character: characters
   * that matter to the syntax, a raw control character, and a lone
   * surrogate's escape.
   */
  static #REPLACEMENTS = Object.freeze([
    '[', ']', '{', '}', '(', ')', '"', '\\', '#', '@', ':', ',', ' ', '\n',
    '0', 'x', 'e', '.', '-', '_', '*', 'v', '\u0000', '\u001b', '\\u{d800}'
  ]);

  /**
   * @type {ReadonlyArray<string>} The valid texts that the malformed ones are
   * made from: the fixed items, meant to be well-formed and of fewer than 200
   * bytes, of the generators of single values.
   */
  static #BASES = Object.freeze([
    new ScalarGenerator(), new IntGenerator(), new FloatGenerator(),
    new StringGenerator(), new BlobGenerator(), new HashGenerator(),
    new ArrayGenerator(), new RecordGenerator(), new InstanceGenerator()
  ]
    .flatMap((g) => g.items(0, 0))
    .filter((item) => (item.claim !== 'error') && (item.bytes.length < 200))
    .map((item) => new TextDecoder().decode(item.bytes)));

  static {
    Object.freeze(this);
  }
}
