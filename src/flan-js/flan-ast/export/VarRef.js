import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { BaseValueParser } from '@this/fval-syntax';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';
import { Block } from '#x/Block';
import { Function } from '#x/Function';
import { If } from '#x/If';
import { Intrinsics } from '#x/Intrinsics';
import { Loop } from '#x/Loop';
import { VarDef } from '#x/VarDef';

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
   * Gets the text of a reference to the variable of the given name, as a
   * program writes it: the name itself where that is a reference to it (an
   * identifier which is not a reserved word); for the name a `block` binds
   * its breaker under, `break <name>`, the form `breaker <name>`; and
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

    const isBare = IdentifierUtil.isIdentifier(name)
      && (name !== VarDef.KEYWORD) && (name !== VarDef.LET_KEYWORD)
      && (name !== If.KEYWORD) && (name !== If.ELSE_KEYWORD)
      && (name !== Block.BREAKER_KEYWORD) && (name !== Block.KEYWORD)
      && (name !== Loop.WHILE_KEYWORD) && (name !== Loop.BREAK_KEYWORD)
      && (name !== Loop.CONTINUE_KEYWORD) && (name !== Function.KEYWORD)
      && (name !== Function.RETURN_KEYWORD)
      && !Intrinsics.WORD_OPERATORS.includes(name)
      && !BaseValueParser.RESERVED_WORDS.includes(name);

    if (isBare) {
      return name;
    }

    // The name a `block` binds its breaker under, `break <name>`, is
    // referred to as `breaker <name>`.
    const prefix = `${Block.BREAK_KEYWORD} `;

    if (name.startsWith(prefix)) {
      const rest = name.slice(prefix.length);

      if (VarRef.referenceTextOf(rest) === rest) {
        return `${Block.BREAKER_KEYWORD} ${rest}`;
      }
    }

    return `#${VarRef.FORM_WORD}("${MessageText.contentOf(name)}")`;
  }

  static {
    Object.freeze(this);
  }
}
