import { StringDecoder } from 'node:string_decoder';

import { ColorMode, TerminalReply } from '@this/cli-common';

/**
 * Filters raw terminal UTF-8 input before it reaches `node:repl`, recognizing:
 *
 * * Opt-Enter (`\x1b\r`, `\x1b\n`, CSI u `\x1b[13;3u`, xterm `modifyOtherKeys`
 *   `\x1b[27;3;13~`) and Shift-Enter (`\x1b[13;2u`, `\x1b[27;2;13~`), invoking
 *   `onAddLine` instead of forwarding the raw sequence so `node:repl` inserts
 *   a literal newline into the current multi-line entry.
 * * Bracketed paste (`\x1b[200~` ... `\x1b[201~`), turning embedded line
 *   breaks (`\r\n`, `\r`, `\n`) inside a paste into `onAddLine` calls and
 *   tabs into two spaces so a multi-line paste lands as one editable entry
 *   without executing prematurely or triggering tab completion.
 * * Outside a paste, the terminal's replies to the background query which
 *   come after the query has stopped waiting for them (see `TerminalQuery`):
 *   an OSC 11 reply (`\x1b]11;` through `\x07` or `\x1b\\`) and a DA1 reply
 *   (`\x1b[?`, digits and `;`, then `c`), as `TerminalReply` and `ColorMode`
 *   define them, each at most {@link ReplInputFilter.#REPLY_MAX_LENGTH}
 *   characters long. Each is dropped whole, so that what was typed around it
 *   reaches `node:repl` as typed. No key sends either.
 *
 * All other bytes (including arrow keys, Home/End, Ctrl/Meta editing keys,
 * and plain Enter) are forwarded unchanged via `onData`.
 *
 * A chunk which ends partway into one of the sequences above holds that
 * part back until the next chunk, for at most
 * {@link ReplInputFilter.#ESC_TIMEOUT_MS} milliseconds, after which it is
 * forwarded as it is: so a lone Escape keypress still reaches `node:repl`,
 * and so does a reply which comes in pieces further apart than that, as text.
 */
export class ReplInputFilter {
  /** @type {(text: string) => void} Forwards normal bytes to `node:repl`. */
  #onData;

  /** @type {() => void} Signals that a newline should be added to the entry. */
  #onAddLine;

  /** @type {StringDecoder} Decodes UTF-8 across chunk boundaries. */
  #decoder = new StringDecoder('utf-8');

  /** @type {string} Buffered prefix of a possible escape sequence. */
  #pending = '';

  /** @type {boolean} Whether input is currently inside a bracketed paste. */
  #inPaste = false;

  /**
   * @type {boolean} Whether the previous character inside a paste was `\r`,
   * so an immediately following `\n` is consumed as the second half of `\r\n`.
   */
  #pasteSawCr = false;

  /**
   * @type {?ReturnType<typeof setTimeout>} Timer flushing a lone `\x1b` if no
   * follow-up byte arrives promptly.
   */
  #escTimer = null;

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} onData Callback receiving normal text to
   *   forward to `node:repl`.
   * @param {() => void} onAddLine Callback invoked when Opt-Enter,
   *   Shift-Enter, or an embedded pasted newline should add a line.
   */
  constructor(onData, onAddLine) {
    this.#onData    = onData;
    this.#onAddLine = onAddLine;
  }

  //
  // Instance members
  //

  /**
   * Cancels any pending escape timer and flushes buffered bytes.
   */
  dispose() {
    this.#clearTimer();

    if (this.#pending.length !== 0) {
      const rest = this.#pending;

      this.#pending = '';
      this.#onData(rest);
    }
  }

  /**
   * Feeds a raw chunk (`Uint8Array` or `string`) from the terminal.
   *
   * @param {Uint8Array|string} chunk The incoming bytes or text.
   */
  push(chunk) {
    this.#clearTimer();

    const decoded = (typeof chunk === 'string')
      ? chunk
      : this.#decoder.write(chunk);
    const text    = this.#pending + decoded;

    this.#pending = '';
    this.#process(text);
  }

  /**
   * Clears the pending escape flush timer, if any.
   */
  #clearTimer() {
    if (this.#escTimer !== null) {
      clearTimeout(this.#escTimer);
      this.#escTimer = null;
    }
  }

  /**
   * Emits text in paste mode, converting embedded line breaks to `onAddLine`
   * and tabs to spaces.
   *
   * @param {string} text Pasted text containing no `\x1b`.
   */
  #emitPaste(text) {
    let chunk = '';

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];

      if (this.#pasteSawCr) {
        this.#pasteSawCr = false;

        if (ch === '\n') {
          continue;
        }
      }

      if ((ch === '\r') || (ch === '\n')) {
        if (chunk.length !== 0) {
          this.#onData(chunk);
          chunk = '';
        }

        this.#pasteSawCr = (ch === '\r');
        this.#onAddLine();
      } else if (ch === '\t') {
        chunk += '  ';
      } else {
        chunk += ch;
      }
    }

    if (chunk.length !== 0) {
      this.#onData(chunk);
    }
  }

  /**
   * Processes decoded text, recognizing escape sequences and buffering any
   * incomplete prefix of a watched sequence at the end of `text`.
   *
   * @param {string} text The text to scan.
   */
  #process(text) {
    let i = 0;

    while (i < text.length) {
      const esc = text.indexOf('\x1b', i);

      if (esc === -1) {
        this.#emitPlain(text.slice(i));
        return;
      }

      if (esc > i) {
        this.#emitPlain(text.slice(i, esc));
        i = esc;
      }

      const tail = text.slice(i);

      if (this.#inPaste) {
        if (tail.startsWith(ReplInputFilter.#PASTE_END)) {
          this.#inPaste    = false;
          this.#pasteSawCr = false;
          i += ReplInputFilter.#PASTE_END.length;
          continue;
        } else if (ReplInputFilter.#PASTE_END.startsWith(tail)) {
          this.#bufferTail(tail);
          return;
        }

        // Literal ESC inside a paste: emit and continue.
        this.#onData('\x1b');
        i += 1;
        continue;
      }

      if (tail.startsWith(ReplInputFilter.#PASTE_START)) {
        this.#inPaste    = true;
        this.#pasteSawCr = false;
        i += ReplInputFilter.#PASTE_START.length;
        continue;
      }

      const matched = ReplInputFilter.#matchAddLine(tail);

      if (matched !== 0) {
        this.#onAddLine();
        i += matched;
        continue;
      }

      const reply = ReplInputFilter.#matchReply(tail);

      if (reply !== 0) {
        i += reply;
        continue;
      }

      if (ReplInputFilter.#isWatchedPrefix(tail)
          || ReplInputFilter.#isReplyPrefix(tail)) {
        this.#bufferTail(tail);
        return;
      }

      // Not a watched sequence: forward `\x1b` and let the next iteration
      // forward the rest up to the next `\x1b`.
      this.#onData('\x1b');
      i += 1;
    }
  }

  /**
   * Buffers an incomplete escape-sequence prefix and schedules a short timer
   * to flush it if no further bytes arrive (e.g. a lone Escape keypress).
   *
   * @param {string} tail The incomplete prefix.
   */
  #bufferTail(tail) {
    this.#pending  = tail;
    this.#escTimer = setTimeout(() => {
      this.#escTimer = null;

      if (this.#pending.length !== 0) {
        const rest = this.#pending;

        this.#pending = '';
        this.#onData(rest);
      }
    }, ReplInputFilter.#ESC_TIMEOUT_MS);
    this.#escTimer.unref?.();
  }

  /**
   * Emits a slice of non-escape text, honoring paste mode if active.
   *
   * @param {string} text Text containing no `\x1b`.
   */
  #emitPlain(text) {
    if (this.#inPaste) {
      this.#emitPaste(text);
    } else {
      this.#onData(text);
    }
  }

  //
  // Static members
  //

  /** @type {number} Milliseconds to wait before flushing a lone `\x1b`. */
  static #ESC_TIMEOUT_MS = 25;

  /** @type {string} Bracketed paste start sequence. */
  static #PASTE_START = '\x1b[200~';

  /** @type {string} Bracketed paste end sequence. */
  static #PASTE_END = '\x1b[201~';

  /**
   * @type {ReadonlyArray<string>} Escape sequences meaning "insert a newline
   * into the current entry instead of submitting": Opt-Enter (Meta+CR/LF,
   * CSI u, modifyOtherKeys) and Shift-Enter (CSI u, modifyOtherKeys).
   */
  static #ADD_LINE_SEQUENCES = Object.freeze([
    '\x1b\r',
    '\x1b\n',
    '\x1b[13;3u',
    '\x1b[13;2u',
    '\x1b[27;3;13~',
    '\x1b[27;2;13~'
  ]);

  /**
   * @type {ReadonlyArray<string>} All watched sequences whose prefixes must be
   * buffered across chunk boundaries.
   */
  static #WATCHED = Object.freeze([
    ReplInputFilter.#PASTE_START,
    ...ReplInputFilter.#ADD_LINE_SEQUENCES
  ]);

  /**
   * @type {number} The longest terminal reply that is dropped, in
   * characters. A terminal's replies are about 30 long, and the bound keeps
   * a prefix held back small.
   */
  static #REPLY_MAX_LENGTH = 64;

  /**
   * @type {RegExp} Matches a terminal reply at the start of the text: the
   * OSC 11 reply and the DA1 reply as the exchange itself recognizes them.
   */
  static #REPLY_REGEX = new RegExp(
    `^(?:${ColorMode.REPLY_REGEX.source}`
    + `|${TerminalReply.DA1_REPLY_REGEX.source})`);

  /**
   * @type {RegExp} Matches a proper prefix of a terminal reply, as the whole
   * text: `\x1b`, `\x1b]` through `\x1b]11;` and what can follow it short of
   * the terminator (the `\x1b` of `\x1b\\` included), and `\x1b[` through
   * `\x1b[?` and its parameters.
   */
  static #REPLY_PREFIX_REGEX = new RegExp(
    '^\x1b(?:'
    + '\\](?:1(?:1(?:;[^\x07\x1b]*\x1b?)?)?)?'
    + '|\\[(?:\\?[0-9;]*)?'
    + ')?$');

  /**
   * Indicates whether `tail` is a proper prefix of any watched escape
   * sequence.
   *
   * @param {string} tail Candidate prefix beginning with `\x1b`.
   * @returns {boolean} `true` if more bytes could complete a watched sequence.
   */
  static #isWatchedPrefix(tail) {
    for (const seq of ReplInputFilter.#WATCHED) {
      if (seq.startsWith(tail)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Indicates whether `tail` is a proper prefix of a terminal reply short
   * enough that the whole reply can be dropped.
   *
   * @param {string} tail Candidate prefix beginning with `\x1b`.
   * @returns {boolean} `true` if more characters could complete a reply.
   */
  static #isReplyPrefix(tail) {
    return (tail.length < ReplInputFilter.#REPLY_MAX_LENGTH)
      && ReplInputFilter.#REPLY_PREFIX_REGEX.test(tail);
  }

  /**
   * Matches a terminal reply at the start of `tail`, returning its length or
   * `0` if none matches.
   *
   * @param {string} tail Text beginning with `\x1b`.
   * @returns {number} Matched reply length, or `0`.
   */
  static #matchReply(tail) {
    const match = ReplInputFilter.#REPLY_REGEX.exec(
      tail.slice(0, ReplInputFilter.#REPLY_MAX_LENGTH));

    return (match === null) ? 0 : match[0].length;
  }

  /**
   * Matches an add-line escape sequence at the start of `tail`, returning its
   * length or `0` if none matches.
   *
   * @param {string} tail Text beginning with `\x1b`.
   * @returns {number} Matched sequence length, or `0`.
   */
  static #matchAddLine(tail) {
    for (const seq of ReplInputFilter.#ADD_LINE_SEQUENCES) {
      if (tail.startsWith(seq)) {
        return seq.length;
      }
    }

    return 0;
  }

  static {
    Object.freeze(this);
  }
}
