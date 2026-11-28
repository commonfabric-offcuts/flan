import { randomFrom } from '../bench/documents.js';

/**
 * The seeded pseudo-random source of one of the diff tool's generators: the
 * bench documents' generator (`mulberry32`), seeded from the tool's seed and
 * the generator's name, so that each generator's sequence depends on the
 * seed and on nothing another generator does. Runtime-neutral.
 */
export class GeneratorRandom {
  /** @type {() => number} The generator, returning floats in `[0, 1)`. */
  #next;

  /**
   * Constructs an instance.
   *
   * @param {number} seed The seed.
   * @param {string} name The name of the generator it is for.
   */
  constructor(seed, name) {
    // FNV-1a over the name, mixed with the seed: the 32-bit offset basis and
    // prime of RFC 9923, over the name's UTF-16 code units.
    let hash = 0x811c9dc5;

    for (let i = 0; i < name.length; i++) {
      hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193) >>> 0;
    }

    this.#next = randomFrom((hash ^ seed) >>> 0);
    Object.freeze(this);
  }

  /**
   * Gets an integer in `[0, n)`.
   *
   * @param {number} n The bound.
   * @returns {number} The integer.
   */
  below(n) {
    return Math.floor(this.#next() * n);
  }

  /**
   * Gets random bytes.
   *
   * @param {number} length How many.
   * @returns {Uint8Array} The bytes.
   */
  bytes(length) {
    const result = new Uint8Array(length);

    for (let i = 0; i < length; i++) {
      result[i] = this.below(256);
    }

    return result;
  }

  /**
   * Gets `true` with the given probability.
   *
   * @param {number} p The probability.
   * @returns {boolean} The result.
   */
  chance(p) {
    return this.#next() < p;
  }

  /**
   * Gets a string of random decimal digits, the first not `0`.
   *
   * @param {number} length How many digits.
   * @returns {string} The digits.
   */
  digits(length) {
    let result = String(1 + this.below(9));

    for (let i = 1; i < length; i++) {
      result += String(this.below(10));
    }

    return result;
  }

  /**
   * Gets an integer in `[min, max]`.
   *
   * @param {number} min The least.
   * @param {number} max The greatest.
   * @returns {number} The integer.
   */
  inRange(min, max) {
    return min + this.below(max - min + 1);
  }

  /**
   * Gets one element of an array.
   *
   * @template T
   * @param {ReadonlyArray<T>} array The array.
   * @returns {T} The element.
   */
  pick(array) {
    return array[this.below(array.length)];
  }

  /**
   * Gets the seed for another generator, such as the bench documents' maker,
   * from this sequence.
   *
   * @returns {number} The seed.
   */
  seed() {
    return this.below(0x100000000);
  }

  static {
    Object.freeze(this);
  }
}
