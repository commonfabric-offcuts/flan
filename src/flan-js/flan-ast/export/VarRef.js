import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';
import { Block } from '#x/Block';
import { ReservedWords } from '#x/ReservedWords';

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
   * Gets the text of a namespace's name as a message shows it where only a name
   * can be meant: as it is, if a program can write it so, and otherwise as a
   * string literal (`"a b"`), its content as a message shows a string's. Where
   * the text is what a program would write, {@link #referenceTextOf} gives it.
   *
   * @param {string} name The name.
   * @returns {string} The text.
   */
  static namespaceTextOf(name) {
    return ReservedWords.has(name)
      ? `"${name}"`
      : IdentifierUtil.nameTextOf(name);
  }

  /**
   * Gets the text of a reference to the variable of the given name, as a
   * program writes it: the name itself where that is a reference to it (an
   * identifier which is not a reserved word); for the name which `this` or
   * `class` refers to, the word (see `ReservedWords.REFERENCE_WORDS`); for the
   * name a `block` binds its breaker under, `break <name>`, the form
   * `breaker <name>`; and
   * otherwise the `#ident("<name>")` form (as for the names loops and
   * functions bind theirs under, `break break` and the like), its string
   * literal's content as a message shows a string's
   * (`MessageText.contentOf()`). As messages write a variable's name, and as
   * a doc comment's `* args:` names an argument.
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

    const word = ReservedWords.REFERENCE_WORDS.get(name);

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

  static {
    Object.freeze(this);
  }
}
