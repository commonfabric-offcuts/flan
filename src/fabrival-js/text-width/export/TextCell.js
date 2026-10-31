import { FabrivalArgumentError } from '@this/error';

/**
 * One cell of text as a terminal lays it out: a grapheme cluster and the
 * number of columns it takes, `0`, `1`, or `2`. A cluster is never split
 * across a column boundary, so this is the unit a renderer cuts and pads
 * by. Instances come from `TextWidth.cells()`.
 */
export class TextCell {
  /** @type {string} The cluster's text. */
  #text;

  /** @type {number} The columns the cluster takes. */
  #width;

  /**
   * Constructs an instance.
   *
   * @param {string} text The cluster's text, non-empty.
   * @param {number} width The columns it takes, `0`, `1`, or `2`.
   */
  constructor(text, width) {
    if ((typeof text !== 'string') || (text === '')) {
      throw FabrivalArgumentError.mustBeNonEmpty('text');
    } else if (![0, 1, 2].includes(width)) {
      throw FabrivalArgumentError.mustBeOneOf('width', ['0', '1', '2']);
    }

    this.#text  = text;
    this.#width = width;
    Object.freeze(this);
  }

  /** @returns {string} The cluster's text. */
  get text() {
    return this.#text;
  }

  /** @returns {number} The columns the cluster takes. */
  get width() {
    return this.#width;
  }

  static {
    Object.freeze(this);
  }
}
