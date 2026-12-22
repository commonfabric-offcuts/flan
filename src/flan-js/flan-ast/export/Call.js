import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { Intrinsics } from '#x/Intrinsics';
import { Literal } from '#x/Literal';
import { Message } from '#x/Message';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Block').Block} Block */
/** @typedef {import('#x/Class').Class} Class */
/** @typedef {import('#x/Function').Function} FlanFunction */
/** @typedef {import('#x/If').If} If */
/** @typedef {import('#x/IsVoid').IsVoid} IsVoid */
/** @typedef {import('#x/Loop').Loop} Loop */
/** @typedef {import('#x/StaticRef').StaticRef} StaticRef */
/** @typedef {import('#x/Super').Super} Super */
/** @typedef {import('#x/SuperConstruct').SuperConstruct} SuperConstruct */
/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/VarRef').VarRef} VarRef */
/** @typedef {import('#x/Throw').Throw} Throw */
/** @typedef {import('#x/Try').Try} Try */
/** @typedef {import('#x/VarSet').VarSet} VarSet */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */

/**
 * @typedef {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|Class|IsVoid|Try|Throw|Super|SuperConstruct
 *   |StaticRef}
 *   FlanExpression
 * An expression node: any node which evaluates to a value (or, for some, to
 * `void`).
 */

/**
 * @typedef {FlanExpression|VarSet} FlanStatement
 * A statement of a block: an expression or an assignment.
 */

/**
 * A call of a method, per the manual's page on Flan AST types: the
 * expression {@link #message}, whose value is a `message`, applied to the
 * value of the expression {@link #target}, which is to say a call of the
 * target's method that the message names, with the message's arguments.
 * Every form which applies to a value is one of these, as the manual defines
 * it, with a {@link Message} node as its message: a getter call `.<name>` is
 * a call of the method `get <name>` with no arguments; the bracket form
 * `[<key>]`, of the method `op []` with the key; the slice forms
 * `[<start>..<end>]` and `[<start>..!<end>]`, of the methods `op [..]` and
 * `op [..!]` with the start and the end (or the start alone for an open end,
 * and `0` for an open start); a call `(<arguments>)`, of the method
 * `op ()`; a method call `.<name>(<arguments>)`, of the method it names; a
 * prefix operator, of the operand's method it is defined as calling; and a
 * comparison operator, or a pickle literal with an expression in it, of the
 * intrinsics object's method it is defined as calling, with an
 * {@link Intrinsics} node as the target. A call whose arguments' shape is
 * decided only as it runs (a spread, an optional argument `?<operand>`, an
 * optional keyword argument `<name>: ?<operand>`, a computed keyword, or a
 * keyword spread) has as its message a call of the intrinsics object's method
 * `message` instead (see {@link Call.applyOf}), and an application of a
 * message, `<target>(*<message>)`, has as its message whatever expression the
 * text gives. Make one with {@link Call.of}, {@link Call.applyOf}, or
 * {@link Call.ofMessage}.
 *
 * As a value, it is the pickle `core.flan.ast.Call@1 { target, message }`
 * (see the manual's page on Flan AST types). The getters {@link #name},
 * {@link #args}, {@link #keywords}, and {@link #argsAreLiterals} give the
 * parts of its message where the message is a {@link Message} node (and the
 * name also where it is the call of `message` with a literal name).
 */
export class Call extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The target, whose method this calls. */
  #target;

  /** @type {FlanExpression} The message, which names the method. */
  #message;

  /**
   * @type {?Message} The message, if it is a {@link Message} node, or
   * `null` if it is any other expression.
   */
  #staticMessage;

  /**
   * Constructs an instance. Use {@link Call.of}, {@link Call.applyOf}, or
   * {@link Call.ofMessage} rather than calling this directly.
   *
   * @param {FlanExpression} target The target, an expression node.
   * @param {FlanExpression} message The message, an expression node.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(target, message, span = null) {
    if (!AstPayload.isExpression(target)) {
      throw FlanArgError.mustBe('target', Call.#EXPRESSION_TYPES);
    } else if (!AstPayload.isExpression(message)) {
      throw FlanArgError.mustBe('message', Call.#EXPRESSION_TYPES);
    }

    const theSpan = AstPayload.spanOf(span);

    super(Call.TAG, AstPayload.payload(
      [['message', message], ['target', target]], theSpan));

    this.#target        = target;
    this.#message       = message;
    this.#staticMessage =
      (message instanceof Message) ? message : null;
    this.#span          = theSpan;
  }

  //
  // Instance members
  //

  /**
   * @returns {?ReadonlyArray<FlanExpression>} The arguments, in order,
   * frozen, if the message is a {@link Message} node; or `null` if it is any
   * other expression.
   */
  get args() {
    return this.#staticMessage?.args ?? null;
  }

  /**
   * @returns {boolean} Whether the message is a {@link Message} node whose
   * every argument is a literal, and none anything which needs evaluating
   * (`true` if there are none).
   */
  get argsAreLiterals() {
    return this.#staticMessage?.argsAreLiterals ?? false;
  }

  /**
   * @returns {?ReadonlyArray<string|FlanExpression>} The keyword arguments,
   * as pairs of a keyword and its expression, in the order written, if the
   * message is a {@link Message} node which has any; or `null` otherwise.
   * Frozen.
   */
  get keywords() {
    return this.#staticMessage?.keywords ?? null;
  }

  /** @returns {'call'} The kind of node this is. */
  get kind() {
    return 'call';
  }

  /** @returns {FlanExpression} The message, which names the method. */
  get message() {
    return this.#message;
  }

  /**
   * @returns {?string} The name of the method, if the text fixes it: the
   * name of a {@link Message} node, or the literal name of a call of the
   * intrinsics object's method `message` (as {@link Call.applyOf} makes);
   * or `null` if the name is decided only as the call runs.
   */
  get name() {
    if (this.#staticMessage !== null) {
      return this.#staticMessage.name;
    }

    const message = this.#message;

    if ((message instanceof Call) && (message.target instanceof Intrinsics)
        && (message.name === Call.MESSAGE_METHOD)) {
      const name = /** @type {ReadonlyArray<*>} */ (message.args)[0];

      if ((name instanceof Literal) && (name.value.typeName === 'symbol')) {
        return /** @type {*} */ (name.value).string;
      }
    }

    return null;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * @returns {?Message} The message, if it is a {@link Message} node, or
   * `null` if it is any other expression.
   */
  get staticMessage() {
    return this.#staticMessage;
  }

  /** @returns {FlanExpression} The target, whose method this calls. */
  get target() {
    return this.#target;
  }

  //
  // Static members
  //

  /** @type {string} The name of the method which the bracket form calls. */
  static BRACKET_METHOD = 'op []';

  /**
   * @type {string} The name of the method which the slice form with an
   * inclusive end (`x[a..b]`) calls.
   */
  static SLICE_METHOD = 'op [..]';

  /**
   * @type {string} The name of the method which the slice form with an
   * exclusive end (`x[a..!b]`) calls.
   */
  static EXCLUSIVE_SLICE_METHOD = 'op [..!]';

  /** @type {string} The name of the method which a call calls. */
  static CALL_METHOD = 'op ()';

  /**
   * @type {string} The name of the intrinsics object's method which makes a
   * message, which a message whose shape is decided only as it runs calls.
   */
  static MESSAGE_METHOD = 'message';

  /**
   * @type {string} The name of the method which `new <class>(<args>)` calls
   * on the class: a class's own method, which makes an instance of it.
   */
  static NEW_METHOD = 'op new';

  /** @type {string} The word which begins construction, `new`. */
  static NEW_KEYWORD = 'new';

  /**
   * @type {string} What the name of the method which a getter call calls
   * begins with, before the getter call's own name.
   */
  static GETTER_PREFIX = 'get ';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Call');

  /** @type {string} The expression node types, for argument errors. */
  static #EXPRESSION_TYPES = AstPayload.EXPRESSION_TYPES;

  /**
   * Makes a pickle whose message's shape is decided only as it runs: the
   * call of the intrinsics object's method `message` with the name (a
   * literal `symbol`), the positional arguments, and the keyword arguments,
   * if any, as expressions (an `array` and a `record`, as they evaluate).
   *
   * @param {FlanExpression} target The target.
   * @param {string} name The name of the method.
   * @param {FlanExpression} args The positional arguments, as one
   *   expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?FlanExpression} [keywords] The keyword arguments, as one
   *   expression, or `null` (the default) for none.
   * @returns {Call} The instance.
   */
  static applyOf(target, name, args, span = null, keywords = null) {
    const parts = [Literal.of(AstPayload.symbol(name)), args];

    if (keywords !== null) {
      parts.push(keywords);
    }

    return new Call(target,
      Call.of(Intrinsics.of(), Call.MESSAGE_METHOD, parts), span);
  }

  /**
   * Gets the calls of the chain which ends at a call: the call itself, its
   * target if that is a call, that one's target if it is, and so on, innermost
   * first, so that the first one's target is no call. A method chain
   * (`t.a().b()`) is such a chain, and so is the chain of calls an array or a
   * record literal is (see the manual's page on Flan AST types): a walk of
   * the tree goes along one with a loop rather than by recursion, so that
   * however long it is, it takes none of the engine's stack.
   *
   * Internal: for the walks of a tree, in this package and in
   * `@this/flan-exec`'s `Translator`.
   *
   * @param {Call} call The call at the chain's end.
   * @returns {Array<Call>} The calls, innermost first.
   */
  static chainOf(call) {
    const chain = [call];

    for (let at = call.target; at instanceof Call; at = at.target) {
      chain.push(at);
    }

    return chain.reverse();
  }

  /**
   * Makes a pickle whose message is a {@link Message} node, with no span of
   * its own, of the given parts.
   *
   * @param {FlanExpression} target The target.
   * @param {string} name The name of the method.
   * @param {Array<FlanExpression>} args The arguments.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?Array<string|FlanExpression>} [keywords] The keyword arguments,
   *   as pairs of a keyword and its expression, or `null` (the default) or
   *   an empty array for none.
   * @returns {Call} The instance.
   */
  static of(target, name, args, span = null, keywords = null) {
    return new Call(target, Message.of(name, args, null, keywords), span);
  }

  /**
   * Makes a pickle of a target and a message.
   *
   * @param {FlanExpression} target The target.
   * @param {FlanExpression} message The message.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Call} The instance.
   */
  static ofMessage(target, message, span = null) {
    return new Call(target, message, span);
  }

  static {
    Object.freeze(this);
  }
}
