import { FlanArgError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Intrinsics } from '#x/Intrinsics';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * @typedef {{ use: string, hint: string, span: FlanSpan }} PlainVoid
 * A `void` written where a value is required: `use`, what the value is for;
 * `hint`, what to write instead, if there is something to say, as what follows
 * the rest of the message, and otherwise empty; and `span`, the span of the
 * `void`.
 */

/**
 * The check that the word `void` itself, in parentheses or not, is not written
 * where a value is required (see the manual's page on evaluation): as an
 * argument, an operand, the value of a variable, an unmarked result, and so on.
 * Any such `void` is sure to be an error at run time. This is only of what is
 * written: another expression which produces `void` is an error at run time,
 * and so is such a `void` in a tree which is given as data.
 *
 * What the value and the options of a template's hole are is for the
 * interpolator to say, so this passes them over.
 */
export class PlainVoids {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} What a positional argument of a call is. */
  static #ARG = 'an argument';

  /** @type {string} What a keyword argument is. */
  static #KEYWORD_ARG = 'a keyword argument';

  /** @type {string} What an operand of an operator is. */
  static #OPERAND = 'an operand';

  /**
   * @type {ReadonlySet<string>} The names of the methods which the unary
   * operators call on their operands.
   */
  static #UNARY_METHODS = new Set(['op !', 'op +', 'op -', 'op ~']);

  /**
   * Finds the first `void`, in the order of the text, which is written where a
   * value is required.
   *
   * @param {FlanNode} root The root of a tree which was parsed from text.
   * @returns {?PlainVoid} The first such, or `null` if none.
   */
  static firstOf(root) {
    if (typeof root?.kind !== 'string') {
      throw FlanArgError.mustBe('root', 'a node of a parsed program');
    }

    /** @type {?PlainVoid} */
    let first = null;

    /** @type {Set<FlanNode>} */
    const holes = new Set();

    const check = (/** @type {*} */ node, /** @type {string} */ use,
        /** @type {string} */ hint = '') => {
      if (PlainVoids.#isVoid(node) && (node.span !== null)
          && ((first === null) || (node.span.start < first.span.start))) {
        first = { use, hint, span: node.span };
      }
    };

    AstWalk.firstOf(root, null, null, null, (node) => {
      PlainVoids.#checkIn(node, holes, check);

      return null;
    });

    return first;
  }

  /**
   * Composes the message for a problem, without its location.
   *
   * @param {PlainVoid} found The problem.
   * @returns {string} The message.
   */
  static messageOf(found) {
    return 'Cannot use an expression which produces `void` as '
      + `${found.use}${found.hint}.`;
  }

  /**
   * Checks what is directly in a node.
   *
   * @param {*} node The node.
   * @param {Set<FlanNode>} holes The records of templates' holes, which this
   *   adds to at a template.
   * @param {(node: *, use: string, hint?: string) => void} check Function to
   *   call with each node which is where a value is required, with what the
   *   value is for, and with a hint, if any.
   */
  static #checkIn(node, holes, check) {
    switch (node.kind) {
      case 'block': {
        for (const v of node.vars) {
          if (!v.opt) {
            check(v.expr, 'the value of a variable');
          }
        }

        if ((node.result !== null) && !node.resultOpt) {
          // The parser makes a block for a constructor which does not call
          // `super()`, and begins it with such a call, which has no span.
          const first = node.statements[0] ?? null;
          const what  = ((first?.kind === 'superConstruct')
              && (first.span === null))
            ? 'constructor'
            : 'block';

          check(node.result, `the result of this ${what}`,
            '; to give none, write `=> ?void`');
        }

        break;
      }

      case 'call': {
        PlainVoids.#checkCall(node, holes, check);
        break;
      }

      case 'class': {
        check(node.superclass, 'a class\'s superclass');
        break;
      }

      case 'function': {
        // With a result guard, the parser has seen to it.
        if ((node.resultGuard === null) && !node.resultOpt) {
          check(node.expr, 'the result of this function',
            '; to give none, write `=> ?void`');
        }

        break;
      }

      case 'guardCheck': {
        if (node.guard.kind !== 'optionalGuard') {
          check(node.expr, 'the value which a guard checks');
        }

        break;
      }

      case 'if': {
        check(node.test, 'a test');
        break;
      }

      case 'throw': {
        check(node.problem, 'the problem of a `throw`');
        break;
      }

      case 'varSet': {
        if (!node.opt) {
          check(node.expr, 'the value of a variable');
        }

        break;
      }

      default: {
        // Nothing in it is where a value is required.
      }
    }
  }

  /**
   * Checks what is directly in a call.
   *
   * @param {*} node The call.
   * @param {Set<FlanNode>} holes As in {@link #checkIn}.
   * @param {(node: *, use: string, hint?: string) => void} check As in
   *   {@link #checkIn}.
   */
  static #checkCall(node, holes, check) {
    const { message, target } = node;

    if (message.kind !== 'message') {
      const name = PlainVoids.#madeNameElseNull(message);

      check(target, (name === null)
        ? 'the receiver of an applied message'
        : PlainVoids.#receiverUseOf(name));
      check(message, 'a message to apply');

      return;
    }

    const { args, name } = message;

    if (target.kind === 'intrinsics') {
      if (name === Intrinsics.INTERPOLATE_METHOD) {
        for (const hole of args.slice(1)) {
          PlainVoids.#noteHole(hole, holes);
        }
      } else if (name.startsWith('infix ')) {
        // The operands of an operator, or a spread's operand, which is checked
        // with what it is in.
        args.forEach((/** @type {*} */ arg) =>
          check(arg, PlainVoids.#OPERAND));
      } else if (name === 'record') {
        if (!holes.has(node)) {
          args.forEach((/** @type {*} */ arg) =>
            check(arg, PlainVoids.#KEYWORD_ARG));
        }
      } else {
        args.forEach((/** @type {*} */ arg) => check(arg, PlainVoids.#ARG));
      }

      return;
    }

    check(target, PlainVoids.#receiverUseOf(name));

    if (PlainVoids.#isEscape(node)) {
      const { form, word } = PlainVoids.#escapeOf(target.name);

      args.forEach((/** @type {*} */ arg) =>
        check(arg, `the value of a \`${word}\``,
          `; to give none, write \`${form}\``));
    } else {
      args.forEach((/** @type {*} */ arg) =>
        check(arg, PlainVoids.#argUseOf(name)));
    }

    const keywords = message.keywords ?? [];

    for (let i = 1; i < keywords.length; i += 2) {
      check(keywords[i], PlainVoids.#KEYWORD_ARG);
    }
  }

  /**
   * Gets what an argument of a call of a method is.
   *
   * @param {string} name The method's name.
   * @returns {string} What it is, with its article.
   */
  static #argUseOf(name) {
    switch (name) {
      case Call.BRACKET_METHOD:         return 'a bracket key';
      case Call.EXCLUSIVE_SLICE_METHOD:
      case Call.SLICE_METHOD:           return 'a slice bound';
      default:                          return PlainVoids.#ARG;
    }
  }

  /**
   * Gets how a program writes the escape which calls a breaker.
   *
   * @param {string} breakerName The name of the breaker.
   * @returns {{ form: string, word: string }} The `form` with no value, such as
   *   `break k`, and the `word` which begins it.
   */
  static #escapeOf(breakerName) {
    const name = breakerName.slice(Block.breakerNameOf('').length);

    switch (name) {
      case 'return': return { form: 'return', word: 'return' };
      case 'break':  return { form: 'break',  word: 'break' };
      default: {
        return { form: `break ${VarRef.referenceTextOf(name)}`, word: 'break' };
      }
    }
  }

  /**
   * Indicates whether a call is a `break` or a `return`.
   *
   * @param {*} node The call, whose message is written out.
   * @returns {boolean} Whether it is.
   */
  static #isEscape(node) {
    return (node.target.kind === 'varRef') && (node.message.name === Block.BREAK_METHOD)
      && node.target.name.startsWith(Block.breakerNameOf(''));
  }

  /**
   * Indicates whether a node is the word `void`, as the parser has it: a block
   * with nothing in it.
   *
   * @param {*} node The node.
   * @returns {boolean} Whether it is.
   */
  static #isVoid(node) {
    return (node.kind === 'block') && (node.statements.length === 0)
      && (node.vars.length === 0) && (node.funcs.length === 0)
      && (node.result === null) && (node.breakerName === null);
  }

  /**
   * Gets the name of the method which a call calls, given the expression which
   * makes the call's message at run time.
   *
   * @param {*} message The expression.
   * @returns {?string} The name, or `null` if the call instead applies a
   *   message, as in `f(*m)`.
   */
  static #madeNameElseNull(message) {
    if ((message.kind !== 'call') || (message.span !== null)
        || (message.target.kind !== 'intrinsics')
        || (message.message.kind !== 'message')
        || (message.message.name !== Call.MESSAGE_METHOD)) {
      return null;
    }

    const name = message.message.args[0];

    return ((name?.kind === 'literal') && (name.value.typeName === 'symbol'))
      ? name.value.string
      : null;
  }

  /**
   * Notes the calls which make the record of a template's hole, and the record
   * of the hole's keywords, which is in it.
   *
   * @param {*} node The record's node: the call which makes a record, or one
   *   which joins such records.
   * @param {Set<FlanNode>} holes Where to note them.
   */
  static #noteHole(node, holes) {
    if ((node.kind !== 'call') || (node.message.kind !== 'message')) {
      return;
    }

    const { args } = node.message;

    if (node.target.kind === 'intrinsics') {
      holes.add(node);

      for (let i = 0; i < (args.length - 1); i += 2) {
        if ((args[i].kind === 'literal')
            && (args[i].value.string === 'keywords')) {
          PlainVoids.#noteHole(args[i + 1], holes);
        }
      }
    } else if (node.message.name === 'overlay') {
      for (const piece of args) {
        PlainVoids.#noteHole(piece, holes);
      }
    }
  }

  /**
   * Gets what the target of a call of a method is.
   *
   * @param {string} name The method's name.
   * @returns {string} What it is, with its article.
   */
  static #receiverUseOf(name) {
    if (PlainVoids.#UNARY_METHODS.has(name)) {
      return PlainVoids.#OPERAND;
    } else if (name.startsWith(Call.GETTER_PREFIX)) {
      return 'the receiver of a getter call';
    }

    switch (name) {
      case Call.BRACKET_METHOD:         return 'the receiver of a bracket form';
      case Call.CALL_METHOD:            return 'the receiver of a call';
      case Call.EXCLUSIVE_SLICE_METHOD:
      case Call.SLICE_METHOD:           return 'the receiver of a slice form';
      case Call.NEW_METHOD:             return 'the class of a `new`';
      default:                          return 'the receiver of a method call';
    }
  }

  static {
    Object.freeze(this);
  }
}
