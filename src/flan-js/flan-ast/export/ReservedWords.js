/**
 * Flan's reserved words: the words that name no variable, declared argument,
 * keyword, block, or anything else a program names with an identifier
 * (see "Reserved words" on the manual's grammar page). This is the one
 * list: the parser checks names against it, `VarRef.referenceTextOf()`
 * writes a reference to a variable of one of these names, but for the
 * {@link #REFERENCE_WORDS}, in the `#ident(...)` form, and the manual's table
 * is checked against it (by `check-docs.js`), so that the table and the list
 * cannot drift.
 *
 * The list is written out word by word, not gathered from the keyword
 * constants of the AST classes, so that a reader (and the docs check) sees
 * it whole; a unit test checks that every keyword constant and every word
 * the value syntax reserves is in it, and that nothing else is.
 */
export class ReservedWords {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The reserved words, in the order of the
   * manual's table: the words the value syntax reserves, then the words of
   * statements and keyword forms, of errors as values, of classes, and the
   * operator words.
   */
  static WORDS = Object.freeze([
    'true', 'false', 'null', 'undefined', 'infinity', 'nan', 'void', 'hole',
    'delete',
    'import', 'export', 'unused', 'const', 'let', 'if', 'else', 'block',
    'breaker', 'while', 'break', 'continue', 'fn', 'return',
    'try', 'catch', 'finally', 'throw',
    'new', 'class', 'final', 'public', 'static', 'this', 'extends', 'super',
    'as', 'instanceof'
  ]);

  /**
   * @type {ReadonlyArray<string>} The reserved words which are references
   * themselves, each to what a class's code binds under it: `this`, the
   * object; `super`, its superclass's side; and `class`, the class, the
   * target of `class.<name>`. A program writes a reference to the binding of
   * one of these names as the word.
   */
  static REFERENCE_WORDS = Object.freeze(['this', 'super', 'class']);

  /** @type {Set<string>} The reserved words, as a set. */
  static #WORD_SET = new Set(ReservedWords.WORDS);

  /**
   * Indicates whether a word is reserved.
   *
   * @param {string} word The word.
   * @returns {boolean} `true` if it is reserved.
   */
  static has(word) {
    return ReservedWords.#WORD_SET.has(word);
  }

  static {
    Object.freeze(this);
  }
}
