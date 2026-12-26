import {
  FabricArray, FabricChar, FabricInt, FabricRecord, FabricSymbol, FormPart
} from '@this/data-model';
import { FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanText } from '@this/text-syntax';

import { IndexedItem } from '#p/IndexedItem';
import { KeywordItem } from '#p/KeywordItem';
import { NodeBox } from '#p/NodeBox';
import { OptItem } from '#p/OptItem';
import { SpreadItem } from '#p/SpreadItem';
import { WithoutItem } from '#p/WithoutItem';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */

/**
 * Checker of the literals with expressions in them, for the ones of which no
 * value can be made, whatever runs: where a part is itself a literal, or
 * `void`, and is nothing which its place takes. Each is a syntax error, with
 * the message which making the value would have, or the one which the syntax
 * has for the same thing. An error is located at the part.
 *
 * A literal is checked once all of it has been read, part by part in the order
 * of the text.
 */
export class LiteralChecker {
  /**
   * @type {(span: ?TextSpan) => object} Function which gets the location of an
   * error, given the span of what it is about.
   */
  #locationOf;

  /**
   * Constructs an instance.
   *
   * @param {(span: ?TextSpan) => object} locationOf Function which gets the
   *   location of an error, given the span of what it is about, or `null` if it
   *   has none.
   */
  constructor(locationOf) {
    this.#locationOf = locationOf;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Checks the arguments of a call, or a message's name and arguments. A call
   * is no literal, but its spreads and computed keywords are read as a
   * literal's are, and checked alike; what else its arguments are is not.
   *
   * @param {Array<*>} args The arguments: each an expression, or a
   *   {@link SpreadItem}, an {@link OptItem}, or a {@link KeywordItem}.
   * @param {*} messageName The expression of a message's name, or `null` if
   *   they are a call's.
   */
  checkArgs(args, messageName) {
    const isMessage = (messageName !== null);

    if (isMessage) {
      this.checkPart('message name', messageName);
    }

    for (const arg of args) {
      if (arg instanceof SpreadItem) {
        this.#checkSpread(arg.operand, 'array');
        this.#checkSpreadArgs(arg.operand);
      } else if (arg instanceof KeywordItem) {
        const { computedKey, key, value } = arg;

        if (computedKey !== null) {
          this.#checkKey(computedKey, !(value instanceof OptItem));
        } else if (key === null) {
          this.#checkSpread(value, 'record');
          continue;
        }

        if (isMessage) {
          this.#checkNotVoid(value, 'a keyword argument');
        }
      } else if (isMessage) {
        this.#checkNotVoid(arg, 'a message argument');
      }
    }
  }

  /**
   * Checks the items of an array literal.
   *
   * @param {Array<*>} items The items, as the base parser class hands them over
   *   (see `BaseValueParser._impl_construct()`).
   * @param {Array<?TextSpan>} spans Each one's span.
   * @param {WeakMap<object, *>} holeRuns The count of each run of holes which
   *   is counted by an expression: an expression node, by the run's own.
   */
  checkArray(items, spans, holeRuns) {
    // How long the array is at least, by its literal parts.
    let length = 0;

    for (const [i, item] of items.entries()) {
      if (typeof item === 'number') {
        length += item;
      } else if (item instanceof SpreadItem) {
        this.#checkSpread(item.operand, 'array');
        length += LiteralChecker.#lengthOf(item.operand);
      } else if (item instanceof IndexedItem) {
        this.#checkIndex(item.index);
        this.#checkNotVoid(item.value, 'an array element');
      } else {
        const node  = (item instanceof NodeBox) ? item.node : null;
        const count = holeRuns.get(node) ?? null;

        if (count === null) {
          this.#checkNotVoid(node, 'an array element');
          length++;
        } else {
          length += this.#checkHoleCount(count);
        }
      }

      if (length > FabricArray.MAX_LENGTH) {
        throw FlanSyntaxError.arrayTooLong(
          FabricArray.MAX_LENGTH, this.#locationOf(spans[i]));
      }
    }
  }

  /**
   * Checks the argument of a `#char(...)` form. If it is a literal, this makes
   * the `char` from it. An argument which is `void`, or an invalid literal, is
   * an error.
   *
   * @param {*} node The argument's expression.
   * @returns {?FabricChar} The `char`, or `null` if the argument is not a
   *   literal.
   */
  charOfElseNull(node) {
    this.#checkNotVoid(node, 'the char content');

    if (node.kind !== 'literal') {
      return null;
    }

    const { typeName, className } = node.value;
    const value                   = /** @type {*} */ (node.value);

    switch (typeName) {
      case 'char': {
        return value;
      }

      case 'int': {
        const result = FabricChar.fromIntElseNull(value.value);

        if (result === null) {
          throw FlanSyntaxError.charOutOfRange(
            String(value.value), this.#locationOf(node.span));
        }

        return result;
      }

      case 'string':
      case 'symbol': {
        const text   = (typeName === 'string') ? value.text : value.string;
        const result = FabricChar.fromTextElseNull(text);

        if (result === null) {
          throw FlanSyntaxError.charWrongLength(typeName,
            FlanText.lengthOf(text), this.#locationOf(node.span));
        }

        return result;
      }

      default: {
        throw FlanSyntaxError.impossibleLiteral(
          FlanRuntimeError.partWrongClass('char content',
            ['Char', 'Int', 'String', 'Symbol'], className),
          this.#locationOf(node.span));
      }
    }
  }

  /**
   * Checks a part of a pickle, a `quant`, a `hash`, or a message.
   *
   * @param {string} part What an error calls the part, such as `quant unit`.
   * @param {*} node The expression which the part is, or anything else for a
   *   part which is known to be right.
   */
  checkPart(part, node) {
    this.#checkNotVoid(node, `the ${part}`);
    this.#checkLiteral(node, (value) => {
      if (part !== 'pickle payload') {
        FormPart.check(part, value);
      }
    });
  }

  /**
   * Checks the entries of a record literal.
   *
   * @param {Array<*>} entries The entries, as the base parser class hands them
   *   over (see `BaseValueParser._impl_construct()`).
   */
  checkRecord(entries) {
    for (const entry of entries) {
      if (entry instanceof SpreadItem) {
        this.#checkSpread(entry.operand, 'record');
        continue;
      }

      const [key, value] = entry;

      if (key instanceof NodeBox) {
        this.#checkKey(key.node, !(value instanceof OptItem)
          && (value !== WithoutItem.INSTANCE));
      }

      this.#checkNotVoid((value instanceof NodeBox) ? value.node : value,
        'a record\'s value');
    }
  }

  /**
   * Checks the count of a run of holes, and gets the least which it may be.
   *
   * @param {*} node The count's expression.
   * @returns {number} The least it may be.
   */
  #checkHoleCount(node) {
    this.#checkNotVoid(node, 'a count of holes');

    if (node.kind !== 'literal') {
      return 0;
    }

    const count = /** @type {BaseFabricValue} */ (node.value);

    if (!(count instanceof FabricInt) || (count.value < 0n)) {
      throw FlanSyntaxError.holeCountNotPositive(this.#locationOf(node.span));
    } else if (count.value > BigInt(FabricArray.MAX_LENGTH)) {
      throw FlanSyntaxError.arrayTooLong(
        FabricArray.MAX_LENGTH, this.#locationOf(node.span));
    }

    return Number(count.value);
  }

  /**
   * Checks the index of an array literal's indexed entry.
   *
   * @param {*} node The index's expression.
   */
  #checkIndex(node) {
    this.#checkNotVoid(node, 'an index');
    this.#checkLiteral(node, (value) => {
      if (!(value instanceof FabricInt)) {
        throw FlanRuntimeError.indexNotInt(value.className);
      } else if (value.value < 0n) {
        throw FlanSyntaxError.indexedEntryNegative(
          String(value.value), this.#locationOf(node.span));
      } else if (value.value >= BigInt(FabricArray.MAX_LENGTH)) {
        throw FlanSyntaxError.arrayTooLong(
          FabricArray.MAX_LENGTH, this.#locationOf(node.span));
      }
    });
  }

  /**
   * Checks the key of a record's entry, or a keyword, which is an expression in
   * parentheses.
   *
   * @param {*} node The key's expression.
   * @param {boolean} isSet Whether the record is sure to have the key, as it is
   *   not for an entry with `delete` or an optional value. A key which it may
   *   not have may be too long for one.
   */
  #checkKey(node, isSet) {
    this.#checkNotVoid(node, 'a record key');
    this.#checkLiteral(node, (value) => {
      const name = FabricRecord.keyNameElseNull(value);

      if (name === null) {
        throw FlanRuntimeError.recordKeyWrongClass(value.className);
      } else if (isSet && FabricSymbol.isTooLong(name)) {
        throw FlanSyntaxError.symbolTooLong(
          FabricSymbol.MAX_LENGTH, this.#locationOf(node.span));
      }
    });
  }

  /**
   * Checks an expression's value, if it is a literal by itself.
   *
   * @param {*} node The expression, or anything else, which passes.
   * @param {(value: BaseFabricValue) => void} check Function which throws an
   *   error if the value is wrong: one which evaluating would give, or a syntax
   *   error.
   */
  #checkLiteral(node, check) {
    if (node?.kind !== 'literal') {
      return;
    }

    try {
      check(/** @type {Literal} */ (node).value);
    } catch (e) {
      throw (e instanceof FlanRuntimeError)
        ? FlanSyntaxError.impossibleLiteral(e, this.#locationOf(node.span))
        : e;
    }
  }

  /**
   * Checks that an expression in a place which takes a value is not `void`.
   *
   * @param {*} node The expression, or anything else, which passes, an
   *   {@link OptItem} among them.
   * @param {string} use What an error says the place is.
   */
  #checkNotVoid(node, use) {
    // `void` is the empty block, with no breaker.
    if ((node?.kind === 'block') && (node.statements.length === 0)
        && (node.vars.length === 0) && (node.funcs.length === 0)
        && (node.result === null) && (node.breakerName === null)) {
      throw FlanSyntaxError.impossibleLiteral(
        FlanRuntimeError.voidFor(use), this.#locationOf(node.span));
    }
  }

  /**
   * Checks a spread's operand, which must convert to what it is spread into.
   *
   * @param {*} node The operand, or `null`, which passes.
   * @param {string} type The type which it converts to: `array` or `record`.
   */
  #checkSpread(node, type) {
    this.#checkNotVoid(node, 'the operand of a spread');
    this.#checkLiteral(node, (value) => value.checkConvertsTo(type));
  }

  /**
   * Checks that a spread among arguments, if its operand is a literal, has no
   * hole.
   *
   * @param {*} node The operand.
   */
  #checkSpreadArgs(node) {
    this.#checkLiteral(node, (value) => {
      if ((value instanceof FabricArray) && (value.size !== value.length)) {
        const items = value.items();

        // There is a hole, so this stops at it.
        while (items.next() && (items.holeCount === 0)) {
          // Past an element.
        }

        throw FlanRuntimeError.argsHaveHole(items.index);
      }
    });
  }

  //
  // Static members
  //

  /**
   * Gets how many elements a spread's operand gives an array, if it is a
   * literal.
   *
   * @param {*} node The operand, which has passed the check, or `null` for
   *   one which the program does not write as a spread.
   * @returns {number} How many, or `0` if it is not a literal.
   */
  static #lengthOf(node) {
    if (node?.kind !== 'literal') {
      return 0;
    }

    const value = /** @type {*} */ (node.value);

    switch (value.typeName) {
      case 'string': return FlanText.lengthOf(value.text);
      case 'record': return value.size;
      default:       return value.length;
    }
  }

  static {
    Object.freeze(this);
  }
}
