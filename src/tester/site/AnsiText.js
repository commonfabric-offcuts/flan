import { HtmlUtil } from './HtmlUtil.js';
import { SgrState } from './SgrState.js';

/**
 * Text colored with ANSI escape sequences, as HTML: the SGR sequences which
 * `fvi` writes at every depth (see `SgrState`), each run of text a `<span>`
 * with its style inline. Runtime-neutral.
 *
 * The scan takes the approach of ANSI-to-HTML converters such as `ansi_up`
 * (Dru Nelson, MIT) and `ansi-to-html` (Rob Burns, MIT): SGR parameters
 * update a running style, and each run of text becomes a `<span>` with
 * inline styles; theirs are stateful streaming parsers, this a one-pass scan.
 */
export class AnsiText {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The escape character, which begins an SGR sequence. */
  static #ESC = '\x1b';

  /** @type {RegExp} Matcher for an SGR sequence, its parameters captured. */
  static #SGR_REGEX = new RegExp(`${AnsiText.#ESC}\\[([0-9;]*)m`, 'g');

  /**
   * Converts colored text to HTML, for the body of a `<pre>`.
   *
   * @param {string} text The text, with SGR sequences.
   * @returns {string} The HTML.
   * @throws {Error} Thrown if the text has an SGR parameter which is not one
   *   of those.
   */
  static htmlOf(text) {
    const state  = new SgrState();
    const pieces = [];
    const regex  = new RegExp(AnsiText.#SGR_REGEX);
    let   at     = 0;

    const emit = (run) => {
      if (run === '') {
        return;
      }

      const escaped = HtmlUtil.escape(run);

      pieces.push(state.isEmpty
        ? escaped
        : `<span style="${state.css}">${escaped}</span>`);
    };

    for (;;) {
      const match = regex.exec(text);

      if (match === null) {
        break;
      }

      emit(text.slice(at, match.index));
      state.apply(match[1]);
      at = match.index + match[0].length;
    }

    emit(text.slice(at));

    return pieces.join('');
  }

  static {
    Object.freeze(this);
  }
}
