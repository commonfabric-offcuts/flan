import { FabricBoolean, FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * A declaration, `const` or `let`, per the manual's Flan page: a statement
 * which binds a name to the value of an expression, for the statements after
 * it. It holds the name and the expression. The expression must produce a
 * value, unless the declaration is optional, which binds the name to `void`
 * where the expression produces `void` (as an omitted optional argument is
 * bound), which is what a call's `?`-marked argument desugars to; the binding
 * is for the statements which follow this one and not for this one. A
 * mutable declaration (`let`) binds the name to a variable, which an
 * assignment (`VarSet`) may later give another value (or, if the declaration
 * is optional, `void`); any other declaration's binding never changes. Make
 * one with {@link VarDef.of}.
 *
 * A declaration may carry its doc comment's text, its `doc` (see the
 * manual's Flan page), which the parser keeps only when asked to; and may be
 * marked `unused`, which says that its name is bound and never used, on
 * purpose (see `UnusedBindings`).
 *
 * As a value, it is the pickle
 * `core.flan.ast.VarDef@1 { name, type?, expr, opt?, mutable?, unused?, doc? }`
 * (see the manual's page on Flan AST types), whose `name` is a `symbol`,
 * whose `type`, a `VarRef`, is there only when a `const` carries a type
 * annotation, whose `opt`, `mutable`, and `unused`, each the `boolean` `true`,
 * are there only for an optional declaration, a mutable one, and one marked
 * unused, and whose `doc`, a `string`, is there only if it has one; the getter
 * {@link #name} gives the name as a plain JS string, as {@link VarDef.of}
 * takes it.
 */
export class VarDef extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {FlanExpression} The expression whose value the name is bound to. */
  #expr;

  /** @type {boolean} Whether the name may be bound to `void`. */
  #opt;

  /** @type {boolean} Whether the declaration is mutable (`let`). */
  #mutable;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /** @type {boolean} Whether the declaration is marked unused. */
  #unused;

  /** @type {?VarRef} The type annotation (`VarRef`), or `null` for none. */
  #type;

  /**
   * Constructs an instance. Use {@link VarDef.of} rather than calling
   * this directly.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [opt] Whether the name may be bound to `void`
   *   (`false` by default).
   * @param {boolean} [mutable] Whether the declaration is mutable, a `let`
   *   (`false` by default, a `const`).
   * @param {?string} [doc] The doc comment's text, or `null` (the default)
   *   for none.
   * @param {boolean} [unused] Whether the declaration is marked unused
   *   (`false` by default).
   * @param {?VarRef} [type] The type annotation (`VarRef`), or `null` (the
   *   default) for none; not allowed on a mutable (`let`) declaration yet.
   */
  constructor(name, expr, span = null, opt = false, mutable = false,
      doc = null, unused = false, type = null) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    } else if (!AstPayload.isExpression(expr)) {
      throw FlanArgError.mustBe('expr', AstPayload.EXPRESSION_TYPES);
    } else if (typeof opt !== 'boolean') {
      throw FlanArgError.mustBe('opt', 'boolean');
    } else if (typeof mutable !== 'boolean') {
      throw FlanArgError.mustBe('mutable', 'boolean');
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('doc', 'string|null');
    } else if (typeof unused !== 'boolean') {
      throw FlanArgError.mustBe('unused', 'boolean');
    } else if ((type !== null)
        && (!(type instanceof FabricPickle)
          || (/** @type {*} */ (type).kind !== 'varRef'))) {
      throw FlanArgError.mustBe('type', 'VarRef|null');
    } else if (mutable && (type !== null)) {
      throw FlanArgError.mustBe('type', 'null on a mutable `VarDef`');
    }

    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, *]>} */
    const fields  = [['expr', expr], ['name', AstPayload.symbol(name)]];

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (mutable) {
      fields.push(['mutable', FabricBoolean.TRUE]);
    }

    if (opt) {
      fields.push(['opt', FabricBoolean.TRUE]);
    }

    if (type !== null) {
      fields.push(['type', type]);
    }

    if (unused) {
      fields.push(['unused', FabricBoolean.TRUE]);
    }

    super(VarDef.TAG, AstPayload.payload(fields, theSpan));

    this.#name    = name;
    this.#expr    = expr;
    this.#opt     = opt;
    this.#mutable = mutable;
    this.#doc     = doc;
    this.#unused  = unused;
    this.#type    = type;
    this.#span    = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {?string} The doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /** @returns {FlanExpression} The expression. */
  get expr() {
    return this.#expr;
  }

  /** @returns {'varDef'} The kind of node this is. */
  get kind() {
    return 'varDef';
  }

  /**
   * @returns {boolean} Whether the declaration is mutable (`let`), binding
   * the name to a variable which an assignment may change.
   */
  get mutable() {
    return this.#mutable;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {boolean} Whether the name may be bound to `void`, where the
   * expression produces `void`.
   */
  get opt() {
    return this.#opt;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {?VarRef} The type annotation (`VarRef`), or `null` for none. */
  get type() {
    return this.#type;
  }

  /**
   * @returns {boolean} Whether the declaration is marked unused: its name
   * bound and, on purpose, never used.
   */
  get unused() {
    return this.#unused;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a `const` declaration. */
  static KEYWORD = 'const';

  /** @type {string} The word which begins a mutable declaration. */
  static LET_KEYWORD = 'let';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('VarDef');

  /**
   * @type {string} The word which marks a definition (or an argument, or a
   * catch name) as unused on purpose.
   */
  static UNUSED_KEYWORD = 'unused';

  /**
   * Makes a pickle.
   *
   * @param {string} name The name.
   * @param {FlanExpression} expr The expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [opt] Whether the name may be bound to `void`
   *   (`false` by default).
   * @param {boolean} [mutable] Whether the declaration is mutable, a `let`
   *   (`false` by default, a `const`).
   * @param {?string} [doc] The doc comment's text, or `null` (the default)
   *   for none.
   * @param {boolean} [unused] Whether the declaration is marked unused
   *   (`false` by default).
   * @param {?VarRef} [type] The type annotation (`VarRef`), or `null` (the
   *   default) for none.
   * @returns {VarDef} The instance.
   */
  static of(name, expr, span = null, opt = false, mutable = false,
      doc = null, unused = false, type = null) {
    return new VarDef(name, expr, span, opt, mutable, doc, unused, type);
  }

  static {
    Object.freeze(this);
  }
}
