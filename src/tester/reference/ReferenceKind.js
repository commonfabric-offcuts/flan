/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/**
 * A kind of value, as the reference documents it: the constants of a namespace
 * which have the same methods beyond those of their class. A skeleton declares
 * one as a class which it does not export, and which is the constants' guard.
 * No program can name that class, so nothing here has its name.
 */
export class ReferenceKind {
  /** @type {ReadonlyArray<string>} The names of the constants, in order. */
  #constantNames;

  /** @type {string} The text of its doc comment. */
  #doc;

  /**
   * @type {ReadonlyArray<ReferenceFunction>} The methods, in the order of its
   * text, each named as Flan names it.
   */
  #methods;

  /**
   * Constructs an instance.
   *
   * @param {{ constantNames: Array<string>, doc: string,
   *   methods: Array<ReferenceFunction> }} fields What it is made of (see the
   *   fields).
   */
  constructor({ constantNames, doc, methods }) {
    this.#constantNames = Object.freeze([...constantNames]);
    this.#doc           = doc;
    this.#methods       = Object.freeze([...methods]);
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<string>} The names of the constants, in order. */
  get constantNames() {
    return this.#constantNames;
  }

  /** @returns {string} The text of its doc comment. */
  get doc() {
    return this.#doc;
  }

  /** @returns {ReadonlyArray<ReferenceFunction>} The methods, in order. */
  get methods() {
    return this.#methods;
  }

  static {
    Object.freeze(this);
  }
}
