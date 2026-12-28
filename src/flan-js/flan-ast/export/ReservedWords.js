/**
 * Flan's reserved words: the words that name no variable, declared argument,
 * keyword, block, or anything else a program names with an identifier
 * (see "Reserved words" on the manual's grammar page). This is the one
 * list: the parser checks names against it, `VarRef.referenceTextOf()`
 * writes a reference to a variable of one of these names in the `#ident(...)`
 * form, and the manual's table is checked against it (by `check-docs.js`), so
 * that the table and the list cannot drift.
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
    'project', 'import', 'export', 'module', 'unused', 'const', 'let', 'if',
    'else', 'block', 'breaker', 'while', 'break', 'continue', 'fn', 'return',
    'try', 'catch', 'finally', 'throw',
    'new', 'class', 'final', 'public', 'static', 'this', 'extends', 'super',
    'as', 'instanceof'
  ]);

  /**
   * @type {ReadonlyMap<string, string>} The reserved words which are references
   * themselves, in a class's code, by the names which they refer to:
   * `Class.THIS_NAME` and `Class.CLASS_NAME`. Neither is a word, so that no
   * reserved word written plainly is a reference to a variable of its own name.
   */
  static REFERENCE_WORDS =
    new Map([['class this', 'this'], ['class class', 'class']]);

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
