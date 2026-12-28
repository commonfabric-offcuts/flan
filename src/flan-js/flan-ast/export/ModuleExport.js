import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * An export of a module by the module which it is directly in, or by the
 * project file, per the manual's page on imports: `export module <name>`. It
 * binds no name. It stands only in a `Program`'s `moduleExports` (the syntax
 * puts it among the program's imports). Make one with {@link ModuleExport.of}.
 *
 * As a value, it is the pickle `core.flan.ast.ModuleExport@1 { name }` (see the
 * manual's page on Flan AST types), whose `name` is a `symbol`, an identifier.
 */
export class ModuleExport extends FabricPickle {
  /** @type {string} The module's name. */
  #name;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance. Use {@link ModuleExport.of} rather than calling
   * this directly.
   *
   * @param {string} name The module's name, an identifier: the last part of its
   *   whole name.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(name, span = null) {
    if ((typeof name !== 'string') || !IdentifierUtil.isIdentifier(name)) {
      throw FlanArgError.mustBe('name', 'an identifier');
    }

    const theSpan = AstPayload.spanOf(span);

    super(ModuleExport.TAG,
      AstPayload.payload([['name', AstPayload.symbol(name)]], theSpan));

    this.#name = name;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {'moduleExport'} The kind of node this is. */
  get kind() {
    return 'moduleExport';
  }

  /** @returns {string} The module's name. */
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

  /** @type {string} The word which comes after `export`. */
  static KEYWORD = 'module';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('ModuleExport');

  /**
   * Makes a pickle.
   *
   * @param {string} name The module's name, an identifier.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {ModuleExport} The instance.
   */
  static of(name, span = null) {
    return new ModuleExport(name, span);
  }

  static {
    Object.freeze(this);
  }
}
