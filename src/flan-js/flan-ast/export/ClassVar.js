import { FabricBoolean, FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * @typedef {{ opt?: boolean, mutable?: boolean, memberClass?: boolean,
 *   unused?: boolean, doc?: ?string, span?: ?FlanSpan }} ClassVarOptions
 * What a class's variable has besides its name, each optional: whether it
 * may hold `void` (`const ?x`, `let ?x`); whether it is mutable (a `let`,
 * which the class's own code may assign after construction); whether it is
 * a member class's slot (and so neither of those); whether it is marked
 * unused; its doc comment's text, if the parser kept it; and its span.
 */

/**
 * A `ClassVar`, per the manual's page on Flan AST types: one instance
 * variable or static variable of a class (see `Class`). It holds the name,
 * whether it may hold `void`, whether it is mutable, whether it is a member
 * class's slot, whether it is marked `unused` (see `UnusedBindings`), and its
 * doc comment's text. Its initializer, if it has one, is an assignment in the
 * class's constructor or static constructor. It is no expression: it stands
 * only in a `Class`'s `instanceVars` and `staticVars`. Make one with {@link
 * ClassVar.of}.
 *
 * As a value, it is the pickle `core.flan.ast.ClassVar@1 { name, opt?,
 * mutable?, memberClass?, unused?, doc? }`, whose `name` is a `symbol`, whose
 * `doc` is a `string`, and whose others are `true`, each optional one only if
 * so.
 */
export class ClassVar extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name, which may be any string. */
  #name;

  /** @type {boolean} Whether it may hold `void`. */
  #opt;

  /** @type {boolean} Whether it is mutable (`let`). */
  #mutable;

  /** @type {boolean} Whether it is a member class's slot. */
  #memberClass;

  /** @type {boolean} Whether it is marked unused. */
  #unused;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /**
   * Constructs an instance. Use {@link ClassVar.of} rather than calling
   * this directly.
   *
   * @param {string} name The name.
   * @param {ClassVarOptions} [options] What else it has.
   */
  constructor(name, options = {}) {
    const {
      opt = false, mutable = false, memberClass = false, unused = false,
      doc = null, span = null
    } = options ?? {};

    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    } else if ((typeof opt !== 'boolean') || (typeof mutable !== 'boolean')
        || (typeof unused !== 'boolean')) {
      throw FlanArgError.mustBe('options', '`opt`, `mutable`, and `unused` '
        + 'booleans');
    } else if ((typeof memberClass !== 'boolean')
        || (memberClass && (opt || mutable))) {
      throw FlanArgError.mustBe('options.memberClass',
        'boolean, `true` only for one neither `opt` nor `mutable`');
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('options.doc', 'string|null');
    }

    const theSpan = AstPayload.spanOf(span);
    /** @type {Array<[string, *]>} */
    const fields  = [];

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (mutable) {
      fields.push(['mutable', FabricBoolean.TRUE]);
    }

    if (memberClass) {
      fields.push(['memberClass', FabricBoolean.TRUE]);
    }

    fields.push(['name', AstPayload.symbol(name)]);

    if (opt) {
      fields.push(['opt', FabricBoolean.TRUE]);
    }

    if (unused) {
      fields.push(['unused', FabricBoolean.TRUE]);
    }

    super(ClassVar.TAG, AstPayload.payload(fields, theSpan));

    this.#name        = name;
    this.#opt         = opt;
    this.#mutable     = mutable;
    this.#memberClass = memberClass;
    this.#unused      = unused;
    this.#doc         = doc;
    this.#span        = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {?string} The doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /** @returns {'classVar'} The kind of node this is. */
  get kind() {
    return 'classVar';
  }

  /** @returns {boolean} Whether it is a member class's slot. */
  get memberClass() {
    return this.#memberClass;
  }

  /**
   * @returns {boolean} Whether it is mutable (`let`), which the class's own
   * code may assign after construction.
   */
  get mutable() {
    return this.#mutable;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {boolean} Whether it may hold `void`. */
  get opt() {
    return this.#opt;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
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
   * @returns {ClassVar} The variable.
   */
  withSpan(span) {
    return new ClassVar(this.#name, {
      opt: this.#opt, mutable: this.#mutable, memberClass: this.#memberClass,
      unused: this.#unused, doc: this.#doc, span
    });
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('ClassVar');

  /**
   * Makes a pickle.
   *
   * @param {string} name The name.
   * @param {ClassVarOptions} [options] What else it has.
   * @returns {ClassVar} The instance.
   */
  static of(name, options = {}) {
    return new ClassVar(name, options);
  }

  static {
    Object.freeze(this);
  }
}
