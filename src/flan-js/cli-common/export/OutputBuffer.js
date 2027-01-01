import { FlanArgError, FlanRuntimeError } from '@this/error';
import { StringUtil, Utf8 } from '@this/util';

/**
 * @typedef {{ outer: ?Call, held: ?{ flush: () => void }, isDone: boolean }}
 * Call A call into a vat, as `Vat.currentCall()` of `@this/flan-exec` has it:
 * the `outer` one which it is inside, or `null` for none; what holds back
 * output printed in it, which an `OutputBuffer` sets; and whether it is done.
 */

/**
 * Output text held so that it is written in batches rather than piece by piece:
 * a run of `fvi` writes each result here, and the text goes on to its
 * destination (the sink) when it is flushed. That happens when the held text
 * reaches a limit, counted in the bytes which it takes as UTF-8, and whenever
 * the owner calls {@link #flush}: a run of `fvi` (`RunOutput`) does so before
 * each read of input (so that a reader of the output sees every result of the
 * input read so far, however slowly the input arrives), before anything is
 * written to another output (so that the results before an error message come
 * before it), and at the end of the run, however it ends. A text which would
 * make the held text longer than a string can be (`StringUtil.MAX_LENGTH`)
 * first flushes what is held, so that it is never joined with it.
 *
 * It is flushed before a call into a vat returns, too, if anything was printed
 * in that call. So whatever is held was printed in the current call, or in one
 * which that is inside. A failure to write text has to be thrown in the vat
 * which printed it. So where what is held has text of calls outside the current
 * one, that is written by itself. If that fails, the failure is kept, and the
 * next write or flush in the call which it is of throws it, or the flush at the
 * end of a call which that made. The text of a call which ended with an error,
 * and a failure to write it, are those of the call outside it from then on.
 *
 * An instance is stateful, holding the text not yet flushed, and the failures
 * not yet thrown.
 */
export class OutputBuffer {
  /** @type {(text: string) => void} Where flushed text goes. */
  #sink;

  /**
   * @type {number} How much text, in bytes of UTF-8, may be held before it is
   * flushed.
   */
  #limit;

  /** @type {() => ?Call} Function which gets the current call into a vat. */
  #currentCall;

  /** @type {Array<string>} The held text of {@link #call}, in order. */
  #pieces = [];

  /**
   * @type {?Call|undefined} The call in which {@link #pieces} was printed, or
   * `null` for none, or `undefined` if nothing has been held since the last
   * flush.
   */
  #call = undefined;

  /**
   * @type {Array<{ call: ?Call, text: string }>} The held text which was
   * printed before {@link #pieces}, in calls which {@link #call} is inside, in
   * order.
   */
  #earlier = [];

  /**
   * @type {Array<{ call: ?Call, error: FlanRuntimeError }>} The failures which
   * are yet to be thrown, each with the call whose text it is of.
   */
  #failures = [];

  /** @type {number} The length of the held text, in UTF-16 code units. */
  #length = 0;

  /** @type {number} The length of the held text, in bytes of UTF-8. */
  #byteLength = 0;

  /**
   * @type {number} The longest the held text may be: `StringUtil.MAX_LENGTH`
   * as it was when this instance was made.
   */
  #maxLength = StringUtil.MAX_LENGTH;

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} sink Where flushed text goes, as one
   *   string per flush, or more where it is of more than one call.
   * @param {number} limit How much text, in bytes of UTF-8, may be held: a
   *   write which brings the held text to this length or past it flushes it. A
   *   positive integer.
   * @param {() => ?Call} [currentCall] Function which gets the current call
   *   into a vat, or `null` for none; by default, there never is one.
   */
  constructor(sink, limit, currentCall = () => null) {
    if (typeof sink !== 'function') {
      throw FlanArgError.mustBe('sink', 'function');
    } else if (!Number.isSafeInteger(limit) || (limit < 1)) {
      throw FlanArgError.mustBe('limit', 'positive integer');
    } else if (typeof currentCall !== 'function') {
      throw FlanArgError.mustBe('currentCall', 'function');
    }

    this.#sink        = sink;
    this.#limit       = limit;
    this.#currentCall = currentCall;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The length of the held text, in bytes of UTF-8. */
  get byteLength() {
    return this.#byteLength;
  }

  /**
   * Sends the held text, if there is any, to the sink. Empties the buffer
   * before calling the sink, so that a sink which throws leaves nothing to
   * be sent twice.
   *
   * @throws {*} Thrown if the sink throws for the text of the current call, or
   *   has thrown for it before.
   */
  flush() {
    const call    = this.#currentCall();
    const failure = this.#takeFailure(call);

    if (this.#length !== 0) {
      const text    = this.#joined();
      const last    = OutputBuffer.#liveOf(this.#call ?? null);
      const earlier = this.#earlier;

      this.#pieces     = [];
      this.#call       = undefined;
      this.#length     = 0;
      this.#byteLength = 0;

      if ((earlier.length === 0) && (last === call)) {
        this.#sink(text);
      } else {
        this.#earlier = [];
        this.#writeByCall([...earlier, { call: last, text }], call);
      }
    }

    if (failure !== null) {
      throw failure;
    }
  }

  /**
   * Holds text for writing, flushing if the held text reaches the limit.
   *
   * @param {string} text The text, which has no unpaired surrogate.
   * @throws {*} Thrown as {@link #flush} does.
   */
  write(text) {
    if (typeof text !== 'string') {
      throw FlanArgError.mustBe('text', 'string');
    } else if (text === '') {
      return;
    } else if (text.length > (this.#maxLength - this.#length)) {
      this.flush();
    }

    const call = this.#currentCall();

    if (call !== this.#call) {
      this.#beginCall(call);
    }

    this.#pieces.push(text);
    this.#length += text.length;

    // Each code unit takes at least a byte, so a text with this many reaches
    // the limit, and there's no need to count its bytes.
    if (text.length >= (this.#limit - this.#byteLength)) {
      this.flush();
      return;
    }

    this.#byteLength += Utf8.lengthOf(text);

    if (this.#byteLength >= this.#limit) {
      this.flush();
    }
  }

  /**
   * Gets ready to hold text of another call than the last text held, if any is.
   *
   * @param {?Call} call The call, which is the current one.
   * @throws {*} Thrown if there is a failure of the call's which is yet to be.
   */
  #beginCall(call) {
    const failure = this.#takeFailure(call);

    if (failure !== null) {
      throw failure;
    }

    if ((this.#pieces.length !== 0)
        && (OutputBuffer.#liveOf(this.#call ?? null) !== call)) {
      this.#earlier.push({ call: this.#call ?? null, text: this.#joined() });
      this.#pieces = [];
    }

    this.#call = call;

    if (call !== null) {
      call.held = this;
    }
  }

  /** @returns {string} The text of {@link #pieces}. */
  #joined() {
    const pieces = this.#pieces;

    return (pieces.length === 1) ? pieces[0] : pieces.join('');
  }

  /**
   * Keeps a failure to write text of a call which the current one is inside,
   * for that call to throw. The one which it made, and is waiting for, has to
   * flush this at its end, so that the failure is thrown then.
   *
   * @param {?Call} call The call whose text it is of.
   * @param {FlanRuntimeError} error The failure.
   * @param {?Call} current The current call.
   */
  #keepFailure(call, error, current) {
    this.#failures.push({ call, error });

    for (let at = current; at !== null; at = at.outer) {
      if (at.outer === call) {
        at.held = this;
        break;
      }
    }
  }

  /**
   * Takes the failures of a call which are yet to be thrown, for throwing the
   * first.
   *
   * @param {?Call} call The call.
   * @returns {?FlanRuntimeError} The first, or `null` if there is none.
   */
  #takeFailure(call) {
    if (this.#failures.length === 0) {
      return null;
    }

    const isOfCall = (/** @type {{ call: ?Call }} */ failure) =>
      (OutputBuffer.#liveOf(failure.call) === call);
    const first    = this.#failures.find(isOfCall);

    this.#failures = this.#failures.filter((f) => !isOfCall(f));

    return first?.error ?? null;
  }

  /**
   * Sends text of more than one call to the sink, that of each by itself.
   *
   * @param {Array<{ call: ?Call, text: string }>} held The text, in order.
   * @param {?Call} current The current call.
   * @throws {*} Thrown if the sink throws for the text of the current call.
   */
  #writeByCall(held, current) {
    /** @type {Array<{ call: ?Call, text: string }>} */
    const parts = [];

    for (const { call, text } of held) {
      const live = OutputBuffer.#liveOf(call);
      const last = parts[parts.length - 1];

      if (last?.call === live) {
        last.text += text;
      } else {
        parts.push({ call: live, text });
      }
    }

    for (const { call, text } of parts) {
      try {
        this.#sink(text);
      } catch (e) {
        if ((call === current) || !(e instanceof FlanRuntimeError)) {
          throw e;
        }

        this.#keepFailure(call, e, current);
      }
    }
  }

  //
  // Static members
  //

  /**
   * Gets the call which text printed in a call is of: that one, or if it is
   * done, the innermost one outside it which is not.
   *
   * @param {?Call} call The call it was printed in, or `null` for none.
   * @returns {?Call} The call it is of, or `null` for none.
   */
  static #liveOf(call) {
    let at = call;

    while (at?.isDone) {
      at = at.outer;
    }

    return at;
  }

  static {
    Object.freeze(this);
  }
}
