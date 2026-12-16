import { FabricBoolean, FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * @typedef {'required'|'opt'|'rest'|'keyword'|'optKeyword'|'keywordRest'}
 *   ArgKind
 * The kind of an argument declaration: a `required` one binds one positional
 * argument; an `opt` one binds one if the call gives it, and otherwise binds
 * its name to `void`; a `rest` one, the last positional one if there is one,
 * binds an array of the positional arguments after those the others take. A
 * `keyword` one binds the keyword argument of its keyword, which the call must
 * give; an `optKeyword` one binds it if the call gives it, and otherwise binds
 * its name to `void`. A `keywordRest` one, the last argument declaration if
 * there is one, binds a record of the keyword arguments that no keyword
 * argument declaration takes (empty if there are none), and lets a call give
 * keywords the function does not otherwise declare.
 */

/**
 * @typedef {{ key?: ?string, type?: ?VarRef, doc?: ?string, unused?: boolean,
 *   span?: ?FlanSpan }} ArgOptions
 * What an argument declaration has besides its name and kind, each optional:
 * its keyword (`key`, for a keyword argument, and only for one), its type
 * predicate (`type`, a `VarRef`, for a function argument only), its doc
 * comment's text (`doc`, which the parser keeps only when asked to), whether
 * it is marked unused, and its span.
 */

/**
 * An `Arg`, per the manual's page on Flan AST types: an argument declaration
 * of a function (see `Function`), or the name a `catch` binds the caught error
 * to (see `Try`), which is one of kind `required`. It holds the name it binds,
 * its kind (see {@link ArgKind}), its keyword if it is a keyword argument, its
 * doc comment's text if it has one, and whether it is marked `unused` (see
 * `UnusedBindings`). It is no expression: it stands only in a `Function`'s
 * `args` and a `Try`'s `catchArg`. Make one with {@link Arg.of}.
 *
 * An argument declaration with no name is a placeholder, written `-`: it takes
 * what a named one of its kind takes, and binds nothing. A function's argument
 * declaration of any kind may be one, with no doc comment and no mark of being
 * unused.
 *
 * As a value, it is the pickle `core.flan.ast.Arg@1 { name?, kind, key?,
 * type?, doc?, unused? }`, whose `name`, `kind`, and `key` are `symbol`s,
 * whose `type` is a `VarRef`, whose `doc` is a `string`, and whose `unused`
 * is `true`, each optional one only if there is one. The getter {@link
 * #argKind} gives the argument declaration's kind (since {@link #kind}, as for
 * every node, gives the node's).
 */
export class Arg extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {?string} The name it binds, which may be any string, or `null`
   * for a placeholder, which binds none.
   */
  #name;

  /** @type {ArgKind} Its kind. */
  #argKind;

  /** @type {?string} Its keyword, or `null` if it is no keyword one. */
  #key;

  /**
   * @type {?VarRef} Its type predicate (`VarRef`), or `null` for none.
   */
  #type;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /** @type {boolean} Whether it is marked unused. */
  #unused;

  /**
   * Constructs an instance. Use {@link Arg.of} rather than calling this
   * directly.
   *
   * @param {?string} name The name it binds, or `null` for a placeholder.
   * @param {ArgKind} argKind Its kind.
   * @param {ArgOptions} [options] What else it has.
   */
  constructor(name, argKind, options = {}) {
    const {
      key = null, type = null, doc = null, unused = false, span = null
    } = options ?? {};
    const isKeyword =
      (argKind === 'keyword') || (argKind === 'optKeyword');

    if ((name !== null) && (typeof name !== 'string')) {
      throw FlanArgError.mustBe('name', 'string or null');
    } else if (!Arg.#KINDS.has(argKind)) {
      throw FlanArgError.mustBeOneOf('argKind', [...Arg.#KINDS]);
    } else if ((name === null) && ((doc !== null) || unused)) {
      throw FlanArgError.mustBe('name',
        'a string for a documented or unused argument');
    } else if (isKeyword ? (typeof key !== 'string') : (key !== null)) {
      throw FlanArgError.mustBe('options.key',
        'a string for a keyword argument, and `null` for any other');
    } else if ((type !== null)
        && (!(type instanceof FabricPickle)
          || (/** @type {*} */ (type).kind !== 'varRef'))) {
      throw FlanArgError.mustBe('options.type', 'VarRef|null');
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('options.doc', 'string|null');
    } else if (typeof unused !== 'boolean') {
      throw FlanArgError.mustBe('options.unused', 'boolean');
    }

    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, *]>} */
    const fields  = [];

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (key !== null) {
      fields.push(['key', AstPayload.symbol(key)]);
    }

    fields.push(['kind', AstPayload.symbol(argKind)]);

    if (name !== null) {
      fields.push(['name', AstPayload.symbol(name)]);
    }

    if (type !== null) {
      fields.push(['type', type]);
    }

    if (unused) {
      fields.push(['unused', FabricBoolean.TRUE]);
    }

    super(Arg.TAG, AstPayload.payload(fields, theSpan));

    this.#name    = name;
    this.#argKind = argKind;
    this.#key     = key;
    this.#type    = type;
    this.#doc     = doc;
    this.#unused  = unused;
    this.#span    = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {ArgKind} The argument declaration's kind. */
  get argKind() {
    return this.#argKind;
  }

  /** @returns {?string} The doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /** @returns {?string} The keyword, or `null` if it is no keyword one. */
  get key() {
    return this.#key;
  }

  /** @returns {'arg'} The kind of node this is. */
  get kind() {
    return 'arg';
  }

  /**
   * @returns {?string} The name it binds, or `null` for a placeholder, which
   * binds none.
   */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {?VarRef} The argument's type predicate, or `null` for none. */
  get type() {
    return this.#type;
  }

  /**
   * @returns {boolean} Whether it is marked unused: its name bound and, on
   * purpose, never used.
   */
  get unused() {
    return this.#unused;
  }

  /**
   * Makes one like this one, but with the given span.
   *
   * @param {?FlanSpan} span The span, or `null` for none.
   * @returns {Arg} The argument declaration.
   */
  withSpan(span) {
    return new Arg(this.#name, this.#argKind, {
      key: this.#key, type: this.#type, doc: this.#doc, unused: this.#unused,
      span
    });
  }

  //
  // Static members
  //

  /**
   * @type {string} The placeholder, written in place of an argument's name:
   * an argument declaration which binds nothing.
   */
  static PLACEHOLDER = '-';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Arg');

  /** @type {Set<string>} The kinds of argument declaration. */
  static #KINDS = new Set([
    'required', 'opt', 'rest', 'keyword', 'optKeyword', 'keywordRest'
  ]);

  /**
   * Makes a pickle.
   *
   * @param {?string} name The name it binds, or `null` for a placeholder.
   * @param {ArgKind} argKind Its kind.
   * @param {ArgOptions} [options] What else it has.
   * @returns {Arg} The instance.
   */
  static of(name, argKind, options = {}) {
    return new Arg(name, argKind, options);
  }

  static {
    Object.freeze(this);
  }
}
