import { HighlightedCode } from './HighlightedCode.js';

/**
 * A text in the docs' notation for signatures and types (see "Form" in
 * `docs/development/documentation-guidelines.md`), such as
 * `.locate(item :: Any, from: from :: ?Int) :: ?Int`, or `type Span = { path ::
 * ?String }`. It is not Flan, but is so near to it that the Flan grammar can
 * highlight it, by way of a stand-in: a text which is Flan, and which has each
 * of the notation's tokens at the same place. Runtime-neutral.
 *
 * The stand-in has `| ` for each `::`, or `: ` for one directly in braces,
 * where it is a field's; a space for each `?`, and for each line break before
 * an indented line, which goes on with what is before it; `let ` for the word
 * `type` of a declaration; and a variable before a signature which begins with
 * a `.`. So `.keys() :: [...Int]` becomes `x.keys() |  [...Int]`, a method call
 * and an operator. A text of some other kind, such as a grammar, becomes one
 * which is not Flan either, and so is not highlighted.
 */
export class TypeNotation {
  /** @type {string} The text. */
  #text;

  /** @type {string} What the stand-in has before the text's own start. */
  #before;

  /** @type {string} The rest of the stand-in, as long as the text is. */
  #body;

  /**
   * Constructs an instance.
   *
   * @param {string} text The text.
   */
  constructor(text) {
    const open = [];

    this.#text   = text;
    this.#before = text.startsWith('.') ? 'x' : '';
    this.#body   = text.replace(TypeNotation.#TOKEN_REGEX, (token) => {
      switch (token) {
        case '::':    return (open.at(-1) === '{') ? ': ' : '| ';
        case '\n':
        case '?':     return ' ';
        case 'type ': return 'let  ';
      }

      if (/^[([{]$/.test(token)) {
        open.push(token);
      } else if (/^[)\]}]$/.test(token)) {
        open.pop();
      }

      return token;
    });

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The stand-in. */
  get standIn() {
    return `${this.#before}${this.#body}`;
  }

  /**
   * Gets this text as highlighted, given its stand-in as highlighted. What the
   * stand-in has in place of a character of the text gives it no color, but
   * for the word `type`, a keyword.
   *
   * @param {HighlightedCode} highlighted The stand-in, highlighted.
   * @returns {HighlightedCode} The text, highlighted.
   */
  restore(highlighted) {
    const kinds = highlighted.kinds
      .slice(this.#before.length)
      .map((kind, at) => (this.#text[at] === this.#body[at]) ? kind : null);

    for (const { index } of this.#text.matchAll(TypeNotation.#TYPE_REGEX)) {
      kinds.fill('keyword', index, index + 'type'.length);
    }

    return new HighlightedCode(this.#text, kinds);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for the word which begins a declaration. */
  static #TYPE_REGEX = /^type (?=[A-Z])/gm;

  /**
   * @type {RegExp} Matcher for what the stand-in differs in, for brackets, and
   * for a string, which is left as it is.
   */
  static #TOKEN_REGEX = /"(?:[^"\\]|\\.)*"|::|\n(?= )|[?()[\]{}]|^type (?=[A-Z])/gm;

  static {
    Object.freeze(this);
  }
}
