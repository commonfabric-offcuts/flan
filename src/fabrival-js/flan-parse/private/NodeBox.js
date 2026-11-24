import { BaseFabricValue } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

/**
 * A Flan AST node, held so that `@this/fval-syntax`'s `BaseValueParser` does
 * not take it for a value. That class tells the literal values it reads from
 * everything else a grammar hands it (parts, spreads, constructions, `void`
 * entries) by whether a thing is a value, and a Flan AST node is one (an
 * instance in the `core.flan.ast` namespace). So the hooks of
 * `LanguageValueParser` hand the base class each node in one of these, and
 * take it out again from whatever the base class hands back.
 */
export class NodeBox {
  /** @type {BaseFabricValue} The node. */
  #node;

  /**
   * Constructs an instance.
   *
   * @param {BaseFabricValue} node The node.
   */
  constructor(node) {
    this.#node = BaseFabricValue.mustBeValue(node);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {BaseFabricValue} The node. */
  get node() {
    return this.#node;
  }

  //
  // Static members
  //

  /**
   * Gets the node in a box.
   *
   * @param {*} box The box.
   * @returns {*} The node.
   */
  static nodeOf(box) {
    if (!(box instanceof NodeBox)) {
      throw FabrivalArgumentError.mustBe('box', 'NodeBox');
    }

    return box.node;
  }

  static {
    Object.freeze(this);
  }
}
