import { DocCommentFile } from '../reference/DocCommentFile.js';
import { DocComment } from './DocComment.js';
import { MarkdownReader } from './MarkdownReader.js';

/**
 * @typedef {import('../reference/DocCommentFile.js').TypeDocSource}
 *   TypeDocSource
 */
/** @typedef {import('./SitePaths.js').TypePageOf} TypePageOf */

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

  /** @type {Map<string, DocCommentFile>} The files of the docs, by path. */
  #files = new Map();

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
    const path  = source.sourcePath;
    const key   = `${path}:${text}`;
    const found = this.#docs.get(key);

    if (found !== undefined) {
      return found;
    }

    const file   = this.#files.get(path) ?? new DocCommentFile(source);
    const reader = new MarkdownReader(file.markdownOf(text), this.#pageOf);
    const result = new DocComment(reader.read());

    this.#files.set(path, file);
    this.#docs.set(key, result);
    this.#problems.push(...reader.problems);

    return result;
  }

  static {
    Object.freeze(this);
  }
}
