import { FabricPickle } from '@this/data-model';
import { IdentifierUtil, MessageText, ReservedWords } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';
import { Block } from '#x/Block';
import { VarId } from '#x/VarId';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/VarId').Id} Id */

/**
 * A variable reference, as an expression or what one begins with: the id of
 * a binding in the environment the expression is evaluated in, the nearest
 * which has that id. For a variable which a program names, that is its name,
 * which is any string. A program writes a reference as the name itself where
 * the name is an identifier which is not a reserved word, and as
 * `#ident("<name>")` for any name; the two mean the same. For one which the
 * language makes, it is a `VarId`. Make one with {@link VarRef.of}.
 *
 * As a value, it is the pickle `core.flan.ast.VarRef@1 { id }` (see the
 * manual's page on Flan AST types), whose `id` is a `symbol` or a `VarId`; the
 * getter {@link #id} gives a `symbol` as a plain JS string, as {@link
 * VarRef.of} takes it.
 */
export class VarRef extends FabricPickle {
  /** @type {Id} The id. */
  #id;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link VarRef.of} rather than calling this
   * directly.
   *
   * @param {Id} id The id.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(id, span = null) {
    VarId.check(id);

    const theSpan = AstPayload.spanOf(span);
    const idValue = (typeof id === 'string') ? AstPayload.symbol(id) : id;

    super(VarRef.TAG, AstPayload.payload([['id', idValue]], theSpan));

    this.#id   = id;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'varRef'} The kind of node this is. */
  get kind() {
    return 'varRef';
  }

  /** @returns {Id} The id. */
  get id() {
    return this.#id;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /**
   * @type {string} The word which, right after a `#`, begins the form of a
   * reference which takes any name: `#ident("<name>")`.
   */
  static FORM_WORD = 'ident';

  /**
   * @type {ReadonlyMap<string, string>} The reserved words which are references
   * themselves, in a class's code, by the names which they refer to:
   * `Class.THIS_NAME` and `Class.CLASS_NAME`. Neither is a word, so that no
   * reserved word written plainly is a reference to a variable of its own name.
   */
  static REFERENCE_WORDS =
    new Map([['class this', 'this'], ['class class', 'class']]);

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VarRef');

  /**
   * Makes a pickle.
   *
   * @param {Id} id The id.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {VarRef} The instance.
   */
  static of(id, span = null) {
    return new VarRef(id, span);
  }

  /**
   * Gets the text of a reference to the variable of the given id, as a program
   * writes it. For a name, that is the name itself where that is a reference to
   * it (an identifier which is not a reserved word); for the name which `this`
   * or `class` refers to, the word (see {@link #REFERENCE_WORDS}); and
   * otherwise the `#ident("<name>")` form, its string literal's content as a
   * message shows a string's (`MessageText.contentOf()`). For a `block`'s
   * breaker, it is the form `breaker <name>`; and for any other `VarId`, which
   * no program refers to but by the whole of an escape, the word which begins
   * that. It is for a message's text of a program, and is how a doc comment's
   * `* args:` names an argument. Where a message has the name alone, {@link
   * #variableTextOf} gives its text.
   *
   * @param {Id} id The id.
   * @returns {string} The text.
   */
  static referenceTextOf(id) {
    const theId = VarId.check(id);

    if (theId instanceof VarId) {
      return VarRef.#textOfRole(theId);
    } else if (IdentifierUtil.isIdentifier(theId)
        && !ReservedWords.has(theId)) {
      return theId;
    }

    return VarRef.REFERENCE_WORDS.get(theId)
      ?? `#${VarRef.FORM_WORD}("${MessageText.contentOf(theId)}")`;
  }

  /**
   * Gets the text of a variable (of any kind, a namespace's name and a named
   * block's included) as a message shows it where the message says what kind of
   * thing it is, or where only a name can be meant. For a name, that is the
   * name itself where that is a reference to the variable; for the name which
   * `this` or `class` refers to, the word; and otherwise a string literal (`"a
   * b"`), its content as a message shows a string's. A reserved word is in a
   * string literal too, as by itself it would be read as the word. For a
   * `VarId`, it is what {@link #referenceTextOf} gives.
   *
   * @param {Id} id The id.
   * @returns {string} The text.
   */
  static variableTextOf(id) {
    const theId = VarId.check(id);

    return (theId instanceof VarId)
      ? VarRef.#textOfRole(theId)
      : (VarRef.REFERENCE_WORDS.get(theId)
        ?? IdentifierUtil.loneNameTextOf(theId));
  }

  /**
   * Gets the text of a reference to a variable which the language makes.
   *
   * @param {VarId} id The id.
   * @returns {string} The text.
   */
  static #textOfRole(id) {
    return (id.name === null)
      ? id.role
      : `${Block.BREAKER_KEYWORD} ${VarRef.referenceTextOf(id.name)}`;
  }

  static {
    Object.freeze(this);
  }
}
