import { MarkdownDoc } from '../lint/MarkdownDoc.js';

/** @typedef {import('./ReferenceClass.js').ReferenceClass} ReferenceClass */
/** @typedef {import('./ReferenceConst.js').ReferenceConst} ReferenceConst */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */
/**
 * @typedef {import('./ReferenceNamespace.js').ReferenceNamespace}
 *   ReferenceNamespace
 */
/**
 * @typedef {{ sourcePath: string, sourceText: string }} TypeDocSource What a
 *   doc comment is in: the path of the file, relative to the project
 *   directory, and its text.
 */

/**
 * A file of system Flan, as the place of the docs in its doc comments, whose
 * text is Markdown. It gives each doc with its place in the file, so that
 * whatever is found in the doc can be reported there. Runtime-neutral.
 */
export class DocCommentFile {
  /** @type {string} The path of the file. */
  #path;

  /** @type {ReadonlyArray<string>} Its lines, without their indentation. */
  #lines;

  /**
   * Constructs an instance.
   *
   * @param {TypeDocSource} source The file.
   */
  constructor({ sourcePath, sourceText }) {
    this.#path  = sourcePath;
    this.#lines = Object.freeze(DocCommentFile.#trimmedLines(sourceText));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets a doc as a Markdown file of its own, in which each line of the doc has
   * the number which it has in this file.
   *
   * @param {string} text The doc's text, which need not be all of a doc
   *   comment.
   * @returns {MarkdownDoc} The Markdown file, at this file's path.
   */
  markdownOf(text) {
    return new MarkdownDoc(
      this.#path, `${'\n'.repeat(this.#indexOf(text))}${text}`);
  }

  /**
   * Finds where a doc's text is in the file. It goes by the text, since the
   * model does not have the place: a file has the same lines as the doc, but
   * for their indentation, and for what is before the first, in the doc of an
   * argument or a result. If the file has the text in several places, then
   * whatever is in it is in each of them, and the first place is the one found.
   *
   * @param {string} text The text.
   * @returns {number} The index of its first line in the file, from 0, which is
   *   also what there is for a text which is not in it.
   */
  #indexOf(text) {
    const [first, ...rest] = DocCommentFile.#trimmedLines(text);

    return Math.max(0, this.#lines.findIndex((line, i) => line.endsWith(first)
      && rest.every((each, j) => each === this.#lines[i + 1 + j])));
  }

  //
  // Static members
  //

  /**
   * Gets every doc which the reference has, each as a Markdown file at its
   * place (see {@link DocCommentFile#markdownOf}). One which a file has in
   * several places is there once.
   *
   * @param {Array<ReferenceNamespace>} namespaces The reference's namespaces.
   * @returns {Array<MarkdownDoc>} The docs, those of each file together.
   */
  static allDocs(namespaces) {
    const result = [];
    const add    = (source, items) => {
      const file  = new DocCommentFile(source);
      const texts = new Set(
        [source.doc, ...items.flatMap(DocCommentFile.#textsOf)]
          .filter((text) => text !== null));

      result.push(...[...texts].map((text) => file.markdownOf(text)));
    };

    for (const { parts, classes } of namespaces) {
      for (const part of parts) {
        add(part, part.exports);
      }

      for (const cls of classes) {
        add(cls, [
          ...((cls.construct === null) ? [] : [cls.construct]), ...cls.methods
        ]);
      }
    }

    return result;
  }

  /**
   * Gets the texts of the docs of one export, or of one member of a class.
   *
   * @param {ReferenceConst|ReferenceFunction} item The export or the member.
   * @returns {Array<?string>} The texts, with `null` for each missing one.
   */
  static #textsOf(item) {
    return ('args' in item)
      ? [item.doc, ...item.args.map(({ doc }) => doc), item.resultDoc]
      : [item.doc];
  }

  /**
   * Gets the lines of a text, without their indentation.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The lines.
   */
  static #trimmedLines(text) {
    return text.split('\n').map((line) => line.trim());
  }

  static {
    Object.freeze(this);
  }
}
