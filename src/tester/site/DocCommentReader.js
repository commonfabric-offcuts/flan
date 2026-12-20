import { MarkdownDoc } from '../lint/MarkdownDoc.js';
import { DocComment } from './DocComment.js';
import { MarkdownReader } from './MarkdownReader.js';

/** @typedef {import('./SitePaths.js').TypePageOf} TypePageOf */
/**
 * @typedef {{ sourcePath: string, sourceText: string }} TypeDocSource What a
 *   doc comment is in: the path of the file, relative to the project
 *   directory, and its text.
 */

/**
 * Reads the docs in the doc comments of system Flan, whose text is Markdown.
 * Each is read once, whatever number of places use it, and so each problem in
 * one is found once. Runtime-neutral.
 */
export class DocCommentReader {
  /** @type {TypePageOf} Function which gets the page a link's path means. */
  #pageOf;

  /** @type {Map<string, DocComment>} What has been read, by `#keyOf()`. */
  #docs = new Map();

  /** @type {Map<string, Array<string>>} The lines of each file, by path. */
  #lines = new Map();

  /** @type {Array<string>} The problems found so far. */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {TypePageOf} pageOf Function which gets the page which a link to a
   *   path means, that of a module's file included, or `null` if it means what
   *   is at the path.
   */
  constructor(pageOf) {
    this.#pageOf = pageOf;
    Object.freeze(this);
  }

  /**
   * @returns {Array<string>} The problems found so far in what has been read,
   * each with the path of the file which has the doc comment, and the line
   * there.
   */
  get problems() {
    return [...this.#problems];
  }

  /**
   * Reads a doc.
   *
   * @param {TypeDocSource} source What it is in.
   * @param {string} text Its text, which need not be all of a doc comment.
   * @returns {DocComment} What it holds.
   */
  read(source, text) {
    const key   = `${source.sourcePath}:${text}`;
    const found = this.#docs.get(key);

    if (found !== undefined) {
      return found;
    }

    // With as many lines before the text as there are in the file, a place in
    // the one has the same line as in the other.
    const before = '\n'.repeat(this.#indexOf(source, text));
    const reader = new MarkdownReader(
      new MarkdownDoc(source.sourcePath, `${before}${text}`), this.#pageOf);
    const result = new DocComment(reader.read());

    this.#docs.set(key, result);
    this.#problems.push(...reader.problems);

    return result;
  }

  /**
   * Finds where a doc's text is in its file. It goes by the text, since the
   * model does not have the place: a file has the same lines as the doc, but
   * for their indentation, and for what is before the first, in the doc of an
   * argument or a result. If the file has the text in several places, then any
   * problem in it is in each of them, and the first place is the one found.
   *
   * @param {TypeDocSource} source What it is in.
   * @param {string} text The text.
   * @returns {number} The index of its first line in the file, from 0, which is
   *   also what there is for a text which is not in it.
   */
  #indexOf({ sourcePath, sourceText }, text) {
    const trimmed = (all) => all.split('\n').map((line) => line.trim());
    const lines   = this.#lines.get(sourcePath) ?? trimmed(sourceText);

    this.#lines.set(sourcePath, lines);

    const [first, ...rest] = trimmed(text);

    return Math.max(0, lines.findIndex((line, i) => line.endsWith(first)
      && rest.every((each, j) => each === lines[i + 1 + j])));
  }

  static {
    Object.freeze(this);
  }
}
