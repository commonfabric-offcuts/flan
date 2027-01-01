import { FlanArgError } from '@this/error';
import { IntfOutputSink, SpanKind, TextBatcher } from '@this/output';

import { AnsiRendering } from '#p/AnsiRendering';
import { AnsiRenderer } from '#x/AnsiRenderer';

/**
 * An output sink that renders styled text as it is written and passes the
 * result through to a function, rather than collecting spans: the styled path
 * of an incremental write, beside `SpanSink`, which collects the spans for
 * `AnsiRenderer.render()`. A renderer wraps a line to its width, which takes
 * the whole line, so we render a line when it ends: each piece of text goes
 * into the line in progress (as `SpanSink` would make it a span, a line end
 * and an indentation included), and each finished line goes on, rendered,
 * with its line end, a part at a time rather than joined, so that a long line
 * costs no copy of its text. This is the rendering `AnsiRenderer.render()`
 * makes of the same spans, which is this one run to its end and joined, byte
 * for byte.
 *
 * The rendered text goes on in batches, as `TextPassSink` passes text on: of
 * `TextPassSink.BATCH_LENGTH` bytes of UTF-8, or the length given to the
 * constructor. {@link #flush} passes on what is held of the lines
 * finished so far, and {@link #end} ends the rendering (its last line, and the
 * bottom border if there is one) and passes on everything. A writer that
 * throws partway through a value leaves its finished lines, through
 * {@link #flush}, and not the line in progress.
 *
 * @implements {IntfOutputSink}
 */
export class AnsiPassSink {
  /** @type {AnsiRendering} The rendering in progress. */
  #rendering;

  /** @type {TextBatcher} The batch of rendered text in progress. */
  #batcher;

  /**
   * Constructs an instance.
   *
   * @param {AnsiRenderer} renderer The renderer: depth, palette, and width.
   * @param {(text: string) => void} write Function that takes the rendered
   *   text, a batch at a time.
   * @param {object} [options] Options: `batchLength`, the batch length in
   *   bytes of UTF-8, an integer of at least 4; `TextPassSink.BATCH_LENGTH`
   *   when absent.
   */
  constructor(renderer, write, options = {}) {
    if (!(renderer instanceof AnsiRenderer)) {
      throw FlanArgError.mustBe('renderer', 'AnsiRenderer');
    }

    const batcher = new TextBatcher(write, options);

    this.#batcher   = batcher;
    this.#rendering =
      new AnsiRendering(renderer, (text) => batcher.write(text));
    Object.freeze(this);
  }

  /**
   * Appends a piece of text, to the line in progress. The text never contains
   * a newline; a line end is written with {@link #newline}.
   *
   * @param {SpanKind} kind The text's kind.
   * @param {string} text The text.
   */
  emit(kind, text) {
    this.#rendering.add(kind, text);
  }

  /**
   * Appends text laid out in lines and groups, as
   * `IntfOutputSink.emitLines()` defines it: by the calls of {@link #newline}
   * and {@link #emit} it specifies.
   *
   * @param {SpanKind} kind The kind of each group.
   * @param {string} text The text, with nothing between its groups.
   * @param {number} lineLength How many of its characters go on each line,
   *   a multiple of `groupLength`.
   * @param {number} groupLength How many of its characters go in each group.
   * @param {string} indentation The indentation of each line.
   */
  emitLines(kind, text, lineLength, groupLength, indentation) {
    for (let line = 0; line < text.length; line += lineLength) {
      const lineEnd = Math.min(line + lineLength, text.length);

      this.newline(indentation);

      for (let group = line; group < lineEnd; group += groupLength) {
        if (group !== line) {
          this.emit(SpanKind.WHITESPACE, ' ');
        }
        this.emit(kind,
          text.slice(group, Math.min(group + groupLength, lineEnd)));
      }
    }
  }

  /**
   * Ends the rendering: renders the line in progress and, if there is a
   * border, the bottom border, and passes on everything held. Nothing is
   * written after this.
   *
   * @param {string} [after] Text to pass on after the rendering, in the last
   *   batch if it fits; `''` by default.
   */
  end(after = '') {
    this.#rendering.end();
    this.#batcher.write(after);
    this.#batcher.flush();
  }

  /**
   * Passes on whatever rendered text is held: the lines finished so far, each
   * with its line end, and the top border if there is one. The line in
   * progress is not rendered until it ends.
   */
  flush() {
    this.#batcher.flush();
  }

  /**
   * Ends a line, which renders it, and indents the next.
   *
   * @param {string} indentation The next line's indentation, which may be
   *   empty.
   */
  newline(indentation) {
    this.#rendering.newline();

    if (indentation !== '') {
      this.#rendering.add(SpanKind.INDENT, indentation);
    }
  }

  static {
    Object.freeze(this);
  }
}
