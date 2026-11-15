/**
 * One item of the diff tool's corpus: a text in one of the formats `fvi`
 * reads values from, with where it came from. Its bytes are the whole of
 * what a run reads, which may be any number of values (a series) or not
 * well-formed at all.
 */
export class CorpusItem {
  /** @type {string} Where it came from, for the report. */
  #source;

  /**
   * @type {string} The format it is read in: `fval1`, `fvj1`, `json`, or
   * `jsonc`.
   */
  #format;

  /** @type {Uint8Array} The text. */
  #bytes;

  /**
   * @type {?string} What its source states it to be, for a generated item: a
   * type name, `error` for a text that is not well-formed, or `any`; `null`
   * for an item of another source.
   */
  #claim;

  /** @type {string} The key under which two items are the same. */
  #key;

  /**
   * Constructs an instance.
   *
   * @param {string} source Where it came from.
   * @param {string} format The format it is read in.
   * @param {Uint8Array} bytes The text.
   * @param {?string} [claim] What its source states it to be, or `null`.
   */
  constructor(source, format, bytes, claim = null) {
    if (!CorpusItem.FORMATS.includes(format)) {
      throw new Error(`Not a format of the corpus: ${format}`);
    }

    this.#source = source;
    this.#format = format;
    this.#bytes  = bytes;
    this.#claim  = claim;
    this.#key    = `${format}:${CorpusItem.#binaryString(bytes)}`;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Uint8Array} The text. */
  get bytes() {
    return this.#bytes;
  }

  /** @returns {?string} What its source states it to be, or `null`. */
  get claim() {
    return this.#claim;
  }

  /** @returns {string} The file name extension for its format. */
  get extension() {
    return CorpusItem.#EXTENSIONS[this.#format];
  }

  /** @returns {string} The format it is read in. */
  get format() {
    return this.#format;
  }

  /**
   * @returns {string} The key under which two items are the same: the format
   * and the bytes.
   */
  get key() {
    return this.#key;
  }

  /** @returns {string} Where it came from. */
  get source() {
    return this.#source;
  }

  /**
   * Makes an item from the same source with another text.
   *
   * @param {string} format The format it is read in.
   * @param {Uint8Array} bytes The text.
   * @returns {CorpusItem} The item.
   */
  withText(format, bytes) {
    return new CorpusItem(this.#source, format, bytes, this.#claim);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The formats a corpus item is read in. */
  static FORMATS = Object.freeze(['fval1', 'fvj1', 'json', 'jsonc']);

  /** @type {Readonly<Record<string, string>>} Each format's extension. */
  static #EXTENSIONS = Object.freeze({
    fval1: 'fval', fvj1: 'fvj1', json: 'json', jsonc: 'jsonc'
  });

  /**
   * Gets the format a file name extension (without its dot) stands for.
   *
   * @param {string} extension The extension.
   * @returns {?string} The format, or `null` if it stands for none.
   */
  static formatOfExtension(extension) {
    for (const [format, ext] of Object.entries(CorpusItem.#EXTENSIONS)) {
      if (ext === extension) {
        return format;
      }
    }

    return null;
  }

  /**
   * Makes a string with one character per byte, for a key.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The string.
   */
  static #binaryString(bytes) {
    const parts = [];

    for (let at = 0; at < bytes.length; at += 8192) {
      parts.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
    }

    return parts.join('');
  }

  static {
    Object.freeze(this);
  }
}
