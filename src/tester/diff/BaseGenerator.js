import { CorpusItem } from './CorpusItem.js';
import { GeneratorRandom } from './GeneratorRandom.js';

/**
 * Base class for the diff tool's generators of corpus items, each a kind of
 * text: a fixed set at the edges of what it covers, the same for every seed,
 * and as many more as asked for, made from the seed. A subclass names itself,
 * states what it makes, and fills in {@link #_impl_fixed} and
 * {@link #_impl_seeded}, each making its items with {@link #_prot_item}.
 * Each item states what it is meant to be (its claim: a type name, `error`
 * for a text meant not to be well-formed, or `any`). Runtime-neutral.
 */
export class BaseGenerator {
  /** @type {string} The name. */
  #name;

  /** @type {string} What it makes, for `--help`. */
  #description;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {string} description What it makes.
   */
  constructor(name, description) {
    this.#name        = name;
    this.#description = description;
  }

  //
  // Subclass contract
  //

  /**
   * Makes the fixed items, the same for every seed.
   *
   * @abstract
   * @param {?object} library_unused The library (the `@this/fabrival`
   *   exports) for a generator that writes values with it, or `null`.
   * @returns {Array<CorpusItem>} The items.
   */
  _impl_fixed(library_unused) {
    throw new Error('Abstract method.');
  }

  /**
   * Makes one item from the seeded source.
   *
   * @abstract
   * @param {GeneratorRandom} random_unused The source.
   * @param {?object} library_unused The library, or `null`; see
   *   {@link #_impl_fixed}.
   * @returns {CorpusItem} The item.
   */
  _impl_seeded(random_unused, library_unused) {
    throw new Error('Abstract method.');
  }

  //
  // Instance members
  //

  /** @returns {string} What it makes. */
  get description() {
    return this.#description;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * Makes the items: the fixed ones, then `count` made from the seed, each
   * with the source `generated <name> #<n>`, numbered from 1.
   *
   * @param {number} seed The seed.
   * @param {number} count How many to make from the seed.
   * @param {?object} [library] The library, or `null`; see
   *   {@link #_impl_fixed}.
   * @returns {Array<CorpusItem>} The items.
   */
  items(seed, count, library = null) {
    const random = new GeneratorRandom(seed, this.#name);
    const made   = this._impl_fixed(library);

    for (let i = 0; i < count; i++) {
      made.push(this._impl_seeded(random, library));
    }

    return made.map((item, i) => new CorpusItem(
      `generated ${this.#name} #${i + 1}`, item.format, item.bytes,
      item.claim));
  }

  /**
   * Makes an item.
   *
   * @param {string} claim What it is meant to be.
   * @param {string} text The text.
   * @param {string} [format] The format it is read in.
   * @returns {CorpusItem} The item.
   */
  _prot_item(claim, text, format = 'fval1') {
    return new CorpusItem(`generated ${this.#name}`, format,
      BaseGenerator.#ENCODER.encode(text), claim);
  }

  //
  // Static members
  //

  /** @type {TextEncoder} Encoder of the texts. */
  static #ENCODER = new TextEncoder();

  static {
    Object.freeze(this);
  }
}
