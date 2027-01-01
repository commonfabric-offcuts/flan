import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil, MessageText, ReservedWords } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';
import { Block } from '#x/Block';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * A variable reference, as an expression or what one begins with: the name
 * of a binding in the environment the expression is evaluated in. The name
 * is any string. A program writes a reference as the name itself where the
 * name is an identifier which is not a reserved word, and as
 * `#ident("<name>")` for any name; the two mean the same. Make one with
 * {@link VarRef.of}.
 *
 * As a value, it is the pickle `core.flan.ast.VarRef@1 { name }` (see the
 * manual's page on Flan AST types), whose `name` is a `symbol`; the getter
 * {@link #name} gives it as a plain JS string, as {@link VarRef.of} takes
 * it.
 */
export class VarRef extends FabricPickle {
  /** @type {string} The name. */
  #name;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link VarRef.of} rather than calling this
   * directly.
   *
   * @param {string} name The name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(name, span = null) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    const theSpan = AstPayload.spanOf(span);

    super(VarRef.TAG,
      AstPayload.payload([['name', AstPayload.symbol(name)]], theSpan));

    this.#name = name;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'varRef'} The kind of node this is. */
  get kind() {
    return 'varRef';
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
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

  /**
   * @type {Set<string>} The names which loops and functions bind their breakers
   * under, which no `breaker` form refers to.
   */
  static #FORM_BREAKERS = Object.freeze(new Set(
    ['break', 'continue', 'return'].map((word) => Block.breakerNameOf(word))));

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VarRef');

  /**
   * Makes a pickle.
   *
   * @param {string} name The name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {VarRef} The instance.
   */
  static of(name, span = null) {
    return new VarRef(name, span);
  }

  /**
   * Gets the text of a reference to the variable of the given name, as a
   * program writes it: the name itself where that is a reference to it (an
   * identifier which is not a reserved word); for the name which `this` or
   * `class` refers to, the word (see {@link #REFERENCE_WORDS}); for the name a
   * `block` binds its breaker under, `break <name>`, the form `breaker <name>`;
   * and otherwise the `#ident("<name>")` form (as for the names loops and
   * functions bind theirs under, `break break` and the like), its string
   * literal's content as a message shows a string's
   * (`MessageText.contentOf()`). It is for a message's text of a program, and
   * is how a doc comment's `* args:` names an argument. Where a message has the
   * name alone, {@link #variableTextOf} gives its text.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static referenceTextOf(name) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    if (IdentifierUtil.isIdentifier(name) && !ReservedWords.has(name)) {
      return name;
    }

    const word = VarRef.REFERENCE_WORDS.get(name);

    if (word !== undefined) {
      return word;
    }

    // The name a `block` binds its breaker under, `break <name>`, is
    // referred to as `breaker <name>`, where the block's name is one a
    // program writes bare.
    const prefix = `${Block.BREAK_KEYWORD} `;

    if (name.startsWith(prefix)) {
      const rest = name.slice(prefix.length);

      if (IdentifierUtil.isIdentifier(rest) && !ReservedWords.has(rest)) {
        return `${Block.BREAKER_KEYWORD} ${rest}`;
      }
    }

    return `#${VarRef.FORM_WORD}("${MessageText.contentOf(name)}")`;
  }

  /**
   * Gets the text of a name of a variable (of any kind, a namespace's and a
   * named block's included) as a message shows it where the message says what
   * kind of thing it names, or where only a name can be meant: the name itself
   * where that is a reference to the variable; for the name which `this` or
   * `class` refers to, the word; for the name a `block` binds its breaker
   * under, the form `breaker <name>`, as a program writes it; and otherwise a
   * string literal (`"a b"`), its content as a message shows a string's. A
   * reserved word is in a string literal too, as by itself it would be read as
   * the word.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static variableTextOf(name) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    }

    const word = VarRef.REFERENCE_WORDS.get(name);

    if (word !== undefined) {
      return word;
    }

    const prefix = Block.breakerNameOf('');

    if (name.startsWith(prefix) && !VarRef.#FORM_BREAKERS.has(name)) {
      const rest = name.slice(prefix.length);

      return `${Block.BREAKER_KEYWORD} ${VarRef.referenceTextOf(rest)}`;
    }

    return IdentifierUtil.loneNameTextOf(name);
  }

  static {
    Object.freeze(this);
  }
}
