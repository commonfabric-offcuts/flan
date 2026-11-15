import { TextBatcher } from '#p/TextBatcher';
import { IntfOutputSink } from '#x/IntfOutputSink';
import { SpanKind } from '#x/SpanKind';
import { TextSink } from '#x/TextSink';

/**
 * An output sink that passes plain text through as it is written, to a
 * function, rather than collecting it: the unstyled path of an incremental
 * write, beside `TextSink`, which collects the whole text. Like `TextSink`, it
 * ignores each piece's kind. The text goes on in batches of about
 * {@link TextPassSink.BATCH_LENGTH} UTF-16 code units (or of the length given
 * to the constructor), not a call per piece: a batch goes on when the next
 * piece would make it longer than that, and the rest when {@link #flush} or
 * {@link #end} is called. A piece of that length or longer goes on by itself.
 * So no string longer than a batch or a piece is made, and the text written has
 * no limit on its length; and since a writer throws partway through a value it
 * cannot write, the text before that point has been written, or is held for
 * {@link #flush}.
 *
 * @implements {IntfOutputSink}
 */
export class TextPassSink {
  /** @type {TextBatcher} The batch in progress. */
  #batcher;

  /**
   * Constructs an instance.
   *
   * @param {(text: string) => void} write Function that takes the text, a
   *   batch at a time.
   * @param {object} [options] Options: `batchLength`, the batch length in
   *   UTF-16 code units, a positive integer; {@link TextPassSink.BATCH_LENGTH}
   *   when absent.
   */
  constructor(write, options = {}) {
    this.#batcher = new TextBatcher(write, options);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Appends a piece of text. The text never contains a newline; a line end
   * is written with {@link #newline}.
   *
   * @param {SpanKind} kind_unused The text's kind, which plain text has no
   *   use for.
   * @param {string} text The text.
   */
  emit(kind_unused, text) {
    this.#batcher.write(text);
  }

  /**
   * Appends text laid out in lines and groups, as
   * `IntfOutputSink.emitLines()` specifies, laid out as `TextSink` lays it
   * out: we have a `TextSink` lay out a run of at most
   * {@link TextPassSink.#LINES_PER_RUN} lines at a time, and pass its text
   * on as one piece, so that a run's text is bounded however long the text
   * is.
   *
   * @param {SpanKind} kind The kind of each group, which plain text has no
   *   use for.
   * @param {string} text The text, with nothing between its groups.
   * @param {number} lineLength How many of its characters go on each line,
   *   a multiple of `groupLength`.
   * @param {number} groupLength How many of its characters go in each group.
   * @param {string} indentation The indentation of each line.
   */
  emitLines(kind, text, lineLength, groupLength, indentation) {
    const runLength = lineLength * TextPassSink.#LINES_PER_RUN;

    for (let start = 0; start < text.length; start += runLength) {
      const lines = new TextSink();

      lines.emitLines(kind, text.slice(start, start + runLength), lineLength,
        groupLength, indentation);
      this.#batcher.write(lines.text);
    }
  }

  /**
   * Ends the text: passes on whatever is held. For plain text, that is all
   * there is to ending it, so this is {@link #flush}.
   */
  end() {
    this.#batcher.flush();
  }

  /**
   * Passes on whatever text is held, as a batch of its own.
   */
  flush() {
    this.#batcher.flush();
  }

  /**
   * Ends a line and indents the next.
   *
   * @param {string} indentation The next line's indentation, which may be
   *   empty.
   */
  newline(indentation) {
    this.#batcher.write('\n');
    this.#batcher.write(indentation);
  }

  //
  // Static members
  //

  /**
   * @type {number} The batch length, in UTF-16 code units, when none is
   * given.
   */
  static BATCH_LENGTH = TextBatcher.DEFAULT_LENGTH;

  /**
   * @type {number} How many lines {@link #emitLines} lays out at a time: few
   * enough that a run's text stays short (a `blob` value's 1,024 lines of 64
   * digits, as the FVAL1 writer hands them over, are about 75 Ki characters
   * laid out), many enough that a run's fixed cost is small.
   */
  static #LINES_PER_RUN = 1024;

  static {
    Object.freeze(this);
  }
}
