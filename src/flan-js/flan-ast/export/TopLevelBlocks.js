import { Block } from '#x/Block';

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A program's top-level blocks: its body, a block, and each block nested in
 * it as a parse of text whose definitions follow statements nests one (see
 * the manual's page on Flan AST types): a block without a breaker which
 * begins with a definition, and which is the result of the block it is in
 * or, where that has none, its last statement. A definition in any of them
 * is at the program's top level, as the text has it.
 */
export class TopLevelBlocks {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Gets the top-level blocks of a body: the body, then each block nested
   * in it, in turn.
   *
   * @param {Block} body The body.
   * @returns {Array<Block>} The blocks, outermost first.
   */
  static chainOf(body) {
    const result = [body];

    for (let block = TopLevelBlocks.#nestedIn(body); block !== null;
      block = TopLevelBlocks.#nestedIn(block)) {
      result.push(block);
    }

    return result;
  }

  /**
   * Gets the definitions at a body's top level, in order: each block's
   * `vars` and then its `funcs`, outermost block first.
   *
   * @param {Block} body The body.
   * @returns {Array<*>} The definitions: `VarDef`s, and `Function` and
   *   `Class` nodes.
   */
  static definitionsOf(body) {
    return TopLevelBlocks.chainOf(body)
      .flatMap((b) => [...b.vars, ...b.funcs]);
  }

  /**
   * Makes a body like a given one, whose innermost top-level block has the
   * given result: each block of the chain is made anew, its nested block
   * replaced by the new one as its result (where it was the block's last
   * statement, that statement gives way to it).
   *
   * @param {Block} body The body, whose innermost block has no result.
   * @param {FlanExpression} result The result.
   * @param {boolean} [resultOpt] Whether the result may produce `void`
   *   (default `false`); a block around a nested one passes its result
   *   through.
   * @returns {Block} The new body.
   */
  static withResult(body, result, resultOpt = false) {
    const chain = TopLevelBlocks.chainOf(body);
    let   inner = TopLevelBlocks.#remade(
      /** @type {Block} */ (chain.at(-1)), result, resultOpt, false);

    for (let i = chain.length - 2; i >= 0; i--) {
      const block = chain[i];

      inner = TopLevelBlocks.#remade(block, inner, true,
        block.result === null);
    }

    return inner;
  }

  /**
   * Gets the block nested in a block, as {@link TopLevelBlocks} describes
   * it, if there is one.
   *
   * @param {Block} block The block.
   * @returns {?Block} The nested block, or `null` if there is none.
   */
  static #nestedIn(block) {
    const { result, statements } = block;
    const last                   = (result === null)
      ? (statements.at(-1) ?? null)
      : result;

    return ((last instanceof Block) && (last.breakerName === null)
        && ((last.vars.length !== 0) || (last.funcs.length !== 0)))
      ? last
      : null;
  }

  /**
   * Makes a block like a given one, with another result, and without its
   * last statement if asked.
   *
   * @param {Block} block The block.
   * @param {FlanExpression} result The result.
   * @param {boolean} resultOpt Whether the result may produce `void`.
   * @param {boolean} dropLast Whether to drop its last statement.
   * @returns {Block} The new block.
   */
  static #remade(block, result, resultOpt, dropLast) {
    const statements = dropLast
      ? block.statements.slice(0, -1)
      : [...block.statements];

    return Block.of(statements, result, block.span, block.breakerName,
      [...block.vars], [...block.funcs], resultOpt);
  }

  static {
    Object.freeze(this);
  }
}
