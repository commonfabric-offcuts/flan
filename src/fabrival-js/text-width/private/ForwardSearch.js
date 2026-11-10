import { FabrivalArgumentError } from '@this/error';

/**
 * Repeated searches of one text for one substring, each for the first
 * occurrence at or after a position. The last search's start and answer are
 * kept, and they answer every later search from a position between the two
 * (or from any later position, when the answer was that there is none), so
 * that searches from positions that never decrease take, all together, time
 * linear in the length of the text. Searches in any other order get the same
 * answers, only without that bound.
 *
 * An instance is stateful, holding the last search's start and answer.
 */
export class ForwardSearch {
  /** @type {string} The text searched. */
  #text;

  /** @type {string} The substring searched for. */
  #target;

  /** @type {number} Where the last search started. */
  #from = 0;

  /**
   * @type {?number} The last search's answer, as from {@link #indexFrom}, or
   * `null` before the first search.
   */
  #found = null;

  /**
   * Constructs an instance.
   *
   * @param {string} text The text to search.
   * @param {string} target The substring to search for, non-empty.
   */
  constructor(text, target) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if ((typeof target !== 'string') || (target === '')) {
      throw FabrivalArgumentError.mustBeNonEmpty('target');
    }

    this.#text   = text;
    this.#target = target;
    Object.freeze(this);
  }

  /**
   * Finds the first occurrence of the target at or after a position.
   *
   * @param {number} from The position, an index into the text.
   * @returns {number} The occurrence's index, or `-1` if there is none.
   */
  indexFrom(from) {
    let found = this.#found;

    if ((found === null)
        || (from < this.#from)
        || ((found !== -1) && (from > found))) {
      found       = this.#text.indexOf(this.#target, from);
      this.#from  = from;
      this.#found = found;
    }

    return found;
  }

  static {
    Object.freeze(this);
  }
}
