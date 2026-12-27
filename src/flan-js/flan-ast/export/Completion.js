import { FabricBoolean } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Function as FunctionNode } from '#x/Function';
import { Loop } from '#x/Loop';

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * @typedef {{ completes: boolean, escapes: Set<string>, held: Set<string> }}
 *   Ending
 * How the evaluation of a node may end: whether it can complete normally; the
 * names of the breakers around the node to whose blocks' ends something in it
 * can escape; and those of them which something in it can hold on to and call
 * later (a reference to the breaker as a value, or anywhere in a function or
 * class), which are among the `escapes` too.
 */

/**
 * The analysis of which statements of a tree can complete normally: that is,
 * after which of them the next statement can run. The rules are close to Java's
 * (The Java Language Specification, Java SE 21, section 14.22, "Unreachable
 * Statements"). They look at the form of the code and at no value in it, but
 * for one: the test of a `while`, where it is the literal `true`. (Java looks
 * at any constant expression there.)
 *
 * A statement can't complete normally if it is:
 *
 * * A `throw`.
 * * An escape: a `return`, `break`, or `continue`, each of which is a call of
 *   `break` on a block's breaker.
 * * An `if` with an `else`, neither of whose arms can.
 * * A `try` whose `finally` can't; or whose body can't, nor its handler if it
 *   has one.
 * * A block one of whose statements can't, or whose result can't, unless
 *   something in the block can escape to the end of it.
 * * A `while (true)`, unless something in it can escape to the end of it. (The
 *   loop in the tree has no other end. A `while` with any other test has an
 *   escape of its own, for when the test gives `false`.)
 *
 * Any other statement can, whatever is in it: an escape or a `throw` within an
 * expression (as an argument, a variable's value, or an `if`'s test) does not
 * count, though what it escapes to does.
 *
 * An escape in a `try` whose `finally` can't complete normally does not get to
 * where it goes. A reference to a breaker as a value counts as an escape to it
 * wherever it is, since what has the value may call it later.
 *
 * What an escape refers to is found by its name alone. A program may declare a
 * variable with a breaker's name (by `#ident(...)`), and a call of `break` on
 * that may do anything, so a name which any declaration in the tree has, or
 * which no block in it binds, is not taken as a breaker's.
 *
 * In the tree of a top-level program, each statement which is an expression is
 * the argument of a call which emits its value. This treats such a call as the
 * statement itself.
 */
export class Completion {
  /** @type {FlanNode} The tree's root. */
  #root;

  /**
   * @type {?Set<string>} The names which are breakers' everywhere in the tree,
   * or `null` before they are needed.
   */
  #breakers = null;

  /**
   * @type {?FlanNode} The first in the text of the unreachable statements found
   * so far, or `null` for none.
   */
  #unreachable = null;

  /**
   * Constructs an instance.
   *
   * @param {FlanNode} root The root of the tree which the nodes asked about are
   *   in.
   */
  constructor(root) {
    if (typeof root?.kind !== 'string') {
      throw FlanArgError.mustBe('root', 'a node of a parsed program');
    }

    this.#root = root;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Indicates whether a statement can complete normally, as the class header
   * describes it.
   *
   * @param {FlanNode} statement The statement, or an expression which is a
   *   block's result.
   * @returns {boolean} Whether it can.
   */
  canComplete(statement) {
    const node = /** @type {*} */ (statement);

    switch (node.kind) {
      case 'block':
      case 'if':
      case 'loop':
      case 'try': {
        return this.#endingOf(node).completes;
      }

      case 'call': {
        const emitted = Completion.#emittedOf(node);

        return (emitted === null)
          ? !this.#isEscape(node)
          : this.canComplete(emitted);
      }

      case 'throw': {
        return false;
      }

      default: {
        return true;
      }
    }
  }

  /**
   * Indicates whether something in a node can escape to the end of the block
   * around it which binds a breaker.
   *
   * @param {FlanNode} node The node.
   * @param {string} breakerName The breaker's name.
   * @returns {boolean} Whether something can.
   */
  canEscapeTo(node, breakerName) {
    return this.#endingOf(node).escapes.has(breakerName);
  }

  /**
   * Finds the first unreachable statement in the text which the tree was parsed
   * from. A statement is unreachable if one before it in its block cannot
   * complete normally. A block's result counts as one of its statements.
   *
   * @returns {?FlanNode} The statement's node, or `null` if there is none. For
   *   a definition, this is the block which it begins.
   */
  firstUnreachable() {
    this.#unreachable = null;
    this.#endingOf(this.#root);

    return this.#unreachable;
  }

  /**
   * Finds how a node's evaluation may end.
   *
   * @param {FlanNode} node The node.
   * @returns {Ending} How it may.
   */
  #endingOf(node) {
    const escapes   = new Set();
    const held      = new Set();
    const completes = this.#addEscapes(node, escapes, held);

    return { completes, escapes, held };
  }

  /**
   * Adds what a node can escape to, and what it can hold on to, to sets of
   * them, and tells whether it can complete normally (see {@link Ending}).
   *
   * @param {*} node The node.
   * @param {Set<string>} escapes What can be escaped to, added to.
   * @param {Set<string>} held What can be held on to, added to.
   * @returns {boolean} Whether it can complete normally.
   */
  #addEscapes(node, escapes, held) {
    const add = (/** @type {*} */ part) =>
      this.#addEscapes(part, escapes, held);

    switch (node.kind) {
      case 'block': {
        const { breakerName } = node;

        if (breakerName === null) {
          return this.#addBlock(node, escapes, held);
        }

        const from        = new Set();
        const ofBlock     = new Set();
        const completes   = this.#addBlock(node, from, ofBlock);
        const isEscapedTo = from.delete(breakerName);

        ofBlock.delete(breakerName);
        Completion.#addAll(escapes, from);
        Completion.#addAll(held, ofBlock);

        return completes || isEscapedTo;
      }

      case 'call': {
        const emitted = Completion.#emittedOf(node);

        if (emitted !== null) {
          return add(emitted);
        } else if (this.#isEscape(node)) {
          add(node.message);
          escapes.add(node.target.name);
          return false;
        }

        this.#addParts(node, escapes, held);
        return true;
      }

      case 'class':
      case 'function': {
        // Its code runs later, if it does.
        const later = new Set();

        if (node.kind === 'class') {
          this.#addParts(node, later, later);
        } else {
          const guards = node.args.map((/** @type {*} */ a) => a.guard);

          for (const part of [...guards, node.resultGuardRef, node.expr]) {
            if (part !== null) {
              this.#addEscapes(part, later, later);
            }
          }
        }

        Completion.#addAll(escapes, later);
        Completion.#addAll(held, later);
        return true;
      }

      case 'if': {
        add(node.test);

        const thenCompletes = add(node.then);
        const elseCompletes = (node.else === null) || add(node.else);

        return thenCompletes || elseCompletes;
      }

      case 'loop': {
        const block = Completion.#endlessBlockOf(node);

        if (block === null) {
          add(node.expr);
        } else {
          const { escapes: from, held: ofBlock } = this.#endingOf(block);

          from.delete(Completion.#BREAK_CONTINUE);
          ofBlock.delete(Completion.#BREAK_CONTINUE);
          Completion.#addAll(escapes, from);
          Completion.#addAll(held, ofBlock);
        }

        return false;
      }

      case 'throw': {
        this.#addParts(node, escapes, held);
        return false;
      }

      case 'try': {
        const { body, finally: last, handler } = node;
        const lastCompletes = (last === null) || add(last);
        // Where the `finally` can't complete normally, no escape gets past it
        // as it is made.
        const from          = lastCompletes ? escapes : new Set();
        const ofParts       = lastCompletes ? held : new Set();
        const bodyCompletes = this.#addEscapes(body, from, ofParts);
        const handlerCompletes = (handler !== null)
          && this.#addEscapes(handler, from, ofParts);

        if (!lastCompletes) {
          Completion.#addAll(escapes, ofParts);
          Completion.#addAll(held, ofParts);
        }

        return lastCompletes && (bodyCompletes || handlerCompletes);
      }

      case 'varRef': {
        if (this.#isBreaker(node.name)) {
          escapes.add(node.name);
          held.add(node.name);
        }

        return true;
      }

      default: {
        this.#addParts(node, escapes, held);
        return true;
      }
    }
  }

  /**
   * Does what {@link #addEscapes} does, for a block, as if it had no breaker.
   * Also notes the block's first unreachable statement, if it has one.
   *
   * @param {Block} block The block.
   * @param {Set<string>} escapes What can be escaped to, added to.
   * @param {Set<string>} held What can be held on to, added to.
   * @returns {boolean} Whether it can complete normally.
   */
  #addBlock(block, escapes, held) {
    const { funcs, result, statements, vars } = block;
    const all       = (result === null) ? statements : [...statements, result];
    let   completes = true;

    for (const part of [...vars.flatMap((v) => [v.guard, v.expr]), ...funcs]) {
      if (part !== null) {
        this.#addEscapes(part, escapes, held);
      }
    }

    for (const part of all) {
      if (!completes) {
        this.#noteUnreachable(part);
      }

      completes = this.#addEscapes(part, escapes, held) && completes;
    }

    return completes;
  }

  /**
   * Adds what the parts of a node can escape to and hold on to (see
   * {@link #addEscapes}). This is one walk through all of the parts which need
   * nothing more than that, so that it uses no more of the stack than any other
   * walk does.
   *
   * @param {FlanNode} node The node.
   * @param {Set<string>} escapes What can be escaped to, added to.
   * @param {Set<string>} held What can be held on to, added to.
   */
  #addParts(node, escapes, held) {
    AstWalk.firstOf(node, null, null, null, (part) => {
      const isPlain = (part === node)
        || ((part.kind === 'call')
          ? ((Completion.#emittedOf(part) === null) && !this.#isEscape(part))
          : !Completion.#KINDS_WITH_RULES.has(part.kind));

      if (isPlain) {
        return null;
      }

      this.#addEscapes(part, escapes, held);
      return AstWalk.SKIP;
    });
  }

  /**
   * Indicates whether a call is an escape: a call of `break` on a breaker.
   *
   * @param {*} call The call.
   * @returns {boolean} Whether it is.
   */
  #isEscape(call) {
    return (call.target.kind === 'varRef')
      && (call.name === Block.BREAK_METHOD)
      && this.#isBreaker(call.target.name);
  }

  /**
   * Notes an unreachable statement, if it comes before any other found.
   *
   * @param {*} node The statement.
   */
  #noteUnreachable(node) {
    const start = node.span?.start ?? null;
    const first = /** @type {*} */ (this.#unreachable);

    if ((start !== null) && ((first === null) || (start < first.span.start))) {
      this.#unreachable = node;
    }
  }

  /**
   * Indicates whether a name is a breaker's everywhere in the tree.
   *
   * @param {string} name The name.
   * @returns {boolean} Whether it is.
   */
  #isBreaker(name) {
    if (!name.startsWith(Completion.#BREAKER_PREFIX)) {
      return false;
    }

    this.#breakers ??= Completion.#breakersOf(this.#root);

    return this.#breakers.has(name);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlySet<string>} The kinds of nodes, other than calls, which
   * {@link #addEscapes} does more with than to add what their parts can escape
   * to, whatever they are in.
   */
  static #KINDS_WITH_RULES = new Set([
    'block', 'class', 'function', 'if', 'loop', 'try', 'varRef'
  ]);

  /** @type {string} What the name of each breaker begins with. */
  static #BREAKER_PREFIX = Block.breakerNameOf('');

  /** @type {string} The breaker name a `while`'s inner block binds. */
  static #BREAK_CONTINUE = Block.breakerNameOf(Loop.CONTINUE_KEYWORD);

  /**
   * Adds the names in a set to another.
   *
   * @param {Set<string>} set The set to add to.
   * @param {Set<string>} names The names.
   */
  static #addAll(set, names) {
    for (const name of names) {
      set.add(name);
    }
  }

  /**
   * Gets the names which are breakers' everywhere in a tree: those which a
   * block binds as its breaker's, and which nothing declares.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {Set<string>} The names.
   */
  static #breakersOf(root) {
    /** @type {Set<string>} */
    const bound    = new Set();
    /** @type {Set<string>} */
    const declared = new Set();
    const declare  = (/** @type {ReadonlyArray<?string>} */ names) => {
      for (const name of names) {
        if (name?.startsWith(Completion.#BREAKER_PREFIX)) {
          declared.add(name);
        }
      }
    };
    const nameOf   = (/** @type {{ name: ?string }} */ d) => d.name;

    AstWalk.firstOf(root, null, null, null, (n) => {
      switch (n.kind) {
        case 'block': {
          if (n.breakerName !== null) {
            bound.add(n.breakerName);
          }

          declare(n.vars.map(nameOf));
          declare(n.funcs.map(nameOf));
          break;
        }

        case 'class': {
          declare([n.name]);
          declare(n.instanceVars.map(nameOf));
          declare(n.instanceFuncs.map(nameOf));
          declare(n.staticVars.map(nameOf));
          declare(n.staticFuncs.map(nameOf));
          break;
        }

        case 'function': {
          declare([n.name]);
          declare(n.args.map(nameOf));
          break;
        }

        case 'program': {
          declare(n.importedNames);
          break;
        }

        case 'try': {
          declare([n.catchName]);
          break;
        }
      }

      return null;
    });

    for (const name of declared) {
      bound.delete(name);
    }

    return bound;
  }

  /**
   * Gets the statement whose value a call emits, if the call is one which the
   * parser makes of a statement of a top-level program: a call of the program's
   * emit function, whose optional argument is the statement.
   *
   * @param {*} call The call.
   * @returns {?FlanNode} The statement, or `null` if it is any other call.
   */
  static #emittedOf(call) {
    if ((call.target.kind !== 'varRef')
        || (call.target.name !== FunctionNode.EMIT_NAME)
        || (call.name !== Call.CALL_METHOD) || (call.args !== null)) {
      return null;
    }

    // The arguments are an array which is made of the statement's value, by a
    // block which declares a variable with that value.
    const block = call.message.args?.[1];

    return ((block?.kind === 'block') && (block.vars.length === 1))
      ? block.vars[0].expr
      : null;
  }

  /**
   * Gets the block of a `while (true)`, from its loop: that is, the block of a
   * `while` whose test is the literal `true`, and so whose loop does not end by
   * its test.
   *
   * @param {Loop} loop The loop.
   * @returns {?FlanNode} The block, or `null` if the loop is any other.
   */
  static #endlessBlockOf(loop) {
    const inner = /** @type {*} */ (loop.expr);

    if ((inner.kind !== 'block')
        || (inner.breakerName !== Completion.#BREAK_CONTINUE)
        || (inner.vars.length !== 0) || (inner.funcs.length !== 0)
        || (inner.statements.length !== 1) || (inner.result !== null)
        || (inner.statements[0].kind !== 'if')) {
      return null;
    }

    const { test, then } = inner.statements[0];

    return ((test.kind === 'literal') && (test.value === FabricBoolean.TRUE))
      ? then
      : null;
  }

  static {
    Object.freeze(this);
  }
}
