import { ColorMode, TerminalReply } from '@this/cli-common';

/**
 * Recognition of a reply of the terminal's to the background query which comes
 * after the query has stopped waiting for it (see `TerminalReply`), so that it
 * can be dropped from what is typed: an OSC 11 reply or a DA1 reply, as the
 * exchange itself recognizes them, of at most {@link LateReply.#MAX_LENGTH}
 * characters. No key sends either.
 */
export class LateReply {
  //
  // Static members
  //

  /**
   * @type {number} The longest reply which is recognized, in characters. A
   * terminal's are about 30 long, and the bound keeps what is held of one
   * small.
   */
  static #MAX_LENGTH = 64;

  /** @type {string} The escape character. */
  static #ESC = '\x1b';

  /** @type {RegExp} Matches a reply at the start of a text. */
  static #REGEX = new RegExp(
    `^(?:${ColorMode.REPLY_REGEX.source}`
    + `|${TerminalReply.DA1_REPLY_REGEX.source})`);

  /**
   * @type {RegExp} Matches the start of a reply, short of all of it, as the
   * whole text.
   */
  static #START_REGEX = new RegExp(
    `^${LateReply.#ESC}(?:`
    + `\\](?:1(?:1(?:;[^\x07${LateReply.#ESC}]*${LateReply.#ESC}?)?)?)?`
    + '|\\[(?:\\?[0-9;]*)?'
    + ')?$');

  /** @type {RegExp} Matches a text whose beginning no key sends. */
  static #SURE_START_REGEX = new RegExp(
    `^${LateReply.#ESC}(?:\\]11;|\\[\\?)`);

  /**
   * Indicates whether a text is the start of a reply, short of all of it, so
   * that the rest may come. It may also be all there is, as an Escape by itself
   * is.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it is.
   */
  static isStart(text) {
    return (text.length < LateReply.#MAX_LENGTH)
      && LateReply.#START_REGEX.test(text);
  }

  /**
   * Indicates whether the start of a reply ({@link LateReply.isStart}) has gone
   * far enough that it can be nothing else, so that the rest is sure to come.
   *
   * @param {string} text The start of a reply.
   * @returns {boolean} `true` iff it has.
   */
  static isSureStart(text) {
    return LateReply.#SURE_START_REGEX.test(text);
  }

  /**
   * Gets the length of the reply at the start of a text.
   *
   * @param {string} text The text.
   * @returns {number} The length, or `0` for no reply.
   */
  static lengthAt(text) {
    const found = LateReply.#REGEX.exec(text.slice(0, LateReply.#MAX_LENGTH));

    return (found === null) ? 0 : found[0].length;
  }

  static {
    Object.freeze(this);
  }
}
