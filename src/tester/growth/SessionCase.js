/**
 * A case of the check of how an interactive session's memory grows: entries of
 * one kind, to be typed over and over, none of which leaves anything which the
 * session has to keep. Runtime-neutral.
 */
export class SessionCase {
  /** @type {string} The name. */
  #name;

  /** @type {ReadonlyArray<string>} The entries, each one line of ASCII. */
  #entries;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {(i: number) => string} entryOf Function that makes an entry, from
   *   its index.
   */
  constructor(name, entryOf) {
    this.#name    = name;
    this.#entries = Object.freeze(Array.from(
      { length: SessionCase.#ENTRY_COUNT }, (_unused, i) => entryOf(i)));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<string>} The entries, each one line of ASCII. */
  get entries() {
    return this.#entries;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  //
  // Static members
  //

  /** @type {number} How many different entries a case has. */
  static #ENTRY_COUNT = 1000;

  /** @type {ReadonlyArray<SessionCase>} The cases. */
  static ALL = Object.freeze([
    new SessionCase('values', (i) => `${i} + 1`),
    new SessionCase('text', (i) => `"${'x'.repeat(60)}${i}".length`),
    new SessionCase('runtime errors', (i) => `[1][@x${i}]`),
    new SessionCase('errors as values', (i) => `new Error(#a@1 [${i}])`),
    new SessionCase('thrown errors', (i) => `throw #a@1 [${i}]`),
    new SessionCase('syntax errors', (i) => `[${i}`),
    new SessionCase('functions declared again', (i) => `fn f${i % 50}() => ${i}`),
    new SessionCase('closures over themselves',
      (i) => `{ let x = ${i}; const f = fn () => [x, f]; => f() }`)
  ]);

  static {
    Object.freeze(this);
  }
}
