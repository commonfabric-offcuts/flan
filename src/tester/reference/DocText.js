import { MarkdownDoc } from '../lint/MarkdownDoc.js';

/**
 * The text of a doc comment, or of an argument's or a result's doc in one:
 * Markdown, with the parts of it which the reference uses apart.
 * Runtime-neutral.
 */
export class DocText {
  /** @type {string} The text, without blank lines at its ends. */
  #text;

  /**
   * Constructs an instance.
   *
   * @param {string} text The text.
   */
  constructor(text) {
    this.#text = text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
    Object.freeze(this);
  }

  /**
   * @returns {{ description: string, examples: string }} The text in two: the
   * fenced blocks which end it, its examples, each with the HTML comment just
   * before it, if it has one; and what is before them. Either may be empty.
   */
  get parts() {
    const lines = this.#text.split('\n');
    let   end   = lines.length;

    for (const block of new MarkdownDoc('', this.#text).blocks.toReversed()) {
      const start = block.line - 1;
      const after = start + block.lines.length + 2;

      if (lines.slice(after, end).some((line) => line.trim() !== '')) {
        break;
      }

      end = start;

      if (block.comment !== null) {
        do {
          end--;
        } while (lines[end].trim() === '');
      }
    }

    return {
      description: lines.slice(0, end).join('\n').trimEnd(),
      examples:    lines.slice(end).join('\n')
    };
  }

  /**
   * @returns {?string} The first sentence, which the text begins with, on one
   * line; or `null` if its first paragraph has no end of a sentence. A
   * sentence ends at a `.`, `!`, or `?` outside a code span, with any closing
   * punctuation after it, and then whitespace or the paragraph's end.
   */
  get firstSentence() {
    const paragraph = this.#text.split(/\n[ \t]*\n/)[0].replace(/\s+/g, ' ');

    for (let at = 0; at < paragraph.length; at++) {
      const rest = paragraph.slice(at);
      const span = /^(`+)(?!`).*?[^`]\1(?!`)/.exec(rest);

      if (span) {
        at += span[0].length - 1;
        continue;
      }

      const end = /^[.!?][)"'*_]*(?= |$)/.exec(rest);

      if (end) {
        return paragraph.slice(0, at + end[0].length);
      }
    }

    return null;
  }

  /** @returns {boolean} Whether it has a heading. */
  get hasHeading() {
    return new MarkdownDoc('', this.#text).anchors.size !== 0;
  }

  /** @returns {string} The text, without blank lines at its ends. */
  get text() {
    return this.#text;
  }

  static {
    Object.freeze(this);
  }
}
