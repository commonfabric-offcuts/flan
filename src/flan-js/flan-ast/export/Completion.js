import { FabricBoolean } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Function as FunctionNode } from '#x/Function';
import { Loop } from '#x/Loop';

/** @typedef {import('#x/ClassVar').ClassVar} ClassVar */

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * @typedef {{ statement: FlanNode, before: FlanNode,
 *   isExpression: boolean }}
 *   Unreachable
 * An unreachable statement: its node (for a definition, the block which it
 * begins); the statement before it, which cannot complete normally; and whether
 * it is an expression which is not its block's result.
 */

/**
 * @typedef {{ name: string, isBreaker: boolean, parent: ?Scope }} Scope
 * A link of the chain of the bindings in scope, the innermost first, of names
 * such as breakers have: the name, and whether it is bound to a block's breaker
 * or by a declaration.
 */

/**
 * @typedef {{ completes: boolean, escapes: Set<string>, held: Set<string> }}
 *   Ending
 * How the evaluation of a node may end: whether it can complete normally; the
 * names of the breakers around the node to whose blocks' ends something in it
 * can escape; and those of them which something in it can hold on to and call
 * later (a reference to the breaker as a value, or anywhere in a function or in
 * the code of a class which may run later), which are among the `escapes` too.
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
 * wherever it is, since what has the value may call it later. So does an escape
 * in a function; and so does one in a class, but for what runs only as the
 * class is made: its superclass expression, and the static constructor of a
 * `final` class. That of any other class runs again as each class under it is
 * made.
 *
 * An escape refers to a breaker by name, as a reference to a variable does: the
 * name is that of its nearest binding. A program may declare a variable with a
 * breaker's name (by `#ident(...)`). Where a name is that variable's, a call of
 * `break` on it is not an escape, and may do anything.
 *
 * In the tree of a top-level program, each statement which is an expression is
 * the argument of a call which emits its value. This treats such a call as the
 * statement itself.
 */
export class Completion {
  /** @type {FlanNode} The tree's root. */
  #root;

  /**
   * @type {?WeakSet<VarRef>} The references in the tree which are to a block's
   * breaker, or `null` before they are needed.
   */
  #breakerRefs = null;

  /**
   * @type {Map<Block, Unreachable>} The unreachable statements found so far:
   * for each block which has any, the first of them in the text.
   */
  #unreachable = new Map();

  /**
   * Constructs an instance.
   *
   * @param {FlanNode} root The root of the tree which has the nodes to be
   *   checked.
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
   * Finds the unreachable statements in the text which the tree was parsed
   * from. A statement is unreachable if one before it in its block cannot
   * complete normally. A block's result counts as one of its statements. This
   * gives only the first of a block's.
   *
   * @returns {Array<Unreachable>} The statements, in the order of the text.
   */
  allUnreachable() {
    this.#unreachable.clear();
    this.#endingOf(this.#root);

    return [...this.#unreachable.values()].sort((a, b) =>
      Completion.#startOf(a.statement) - Completion.#startOf(b.statement));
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

      case 'class': {
        const vars      = [...node.instanceVars, ...node.staticVars];
        const functions = [
          node.instanceConstructor, ...node.instanceMethods,
          ...node.instanceFuncs, ...node.staticMethods, ...node.staticFuncs
        ];

        add(node.superclass);

        if (node.isFinal) {
          add(node.staticConstructor.expr);
        } else {
          // It runs again as each class under this one is made.
          functions.push(node.staticConstructor);
        }

        this.#addLater(
          [...vars.map((/** @type {ClassVar} */ v) => v.guard), ...functions],
          escapes, held);
        return true;
      }

      case 'function': {
        const guards = node.args.map((/** @type {*} */ a) => a.guard);

        this.#addLater([...guards, node.resultGuardRef, node.expr], escapes,
          held);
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
        if (this.#isBreaker(node)) {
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

    for (const [i, part] of all.entries()) {
      if (!completes) {
        this.#noteUnreachable(block, part, all[i - 1],
          (i < statements.length) && !Completion.#isDefinition(part));
      }

      completes = this.#addEscapes(part, escapes, held) && completes;
    }

    return completes;
  }

  /**
   * Adds what code which runs later, if it does, can escape to. It can hold on
   * to all of that.
   *
   * @param {ReadonlyArray<?FlanNode>} parts The code: nodes, and `null` for
   *   each which there isn't.
   * @param {Set<string>} escapes What can be escaped to, added to.
   * @param {Set<string>} held What can be held on to, added to.
   */
  #addLater(parts, escapes, held) {
    const later = new Set();

    for (const part of parts) {
      if (part !== null) {
        this.#addEscapes(part, later, later);
      }
    }

    Completion.#addAll(escapes, later);
    Completion.#addAll(held, later);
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
      && this.#isBreaker(call.target);
  }

  /**
   * Notes an unreachable statement, if it comes before any other found in its
   * block.
   *
   * @param {Block} block The block.
   * @param {*} statement The statement.
   * @param {*} before The statement before it.
   * @param {boolean} isExpression Whether it is an expression which is not its
   *   block's result.
   */
  #noteUnreachable(block, statement, before, isExpression) {
    const start = statement.span?.start ?? null;
    const first = this.#unreachable.get(block);

    if ((start !== null) && ((first === undefined)
        || (start < Completion.#startOf(first.statement)))) {
      this.#unreachable.set(block, { statement, before, isExpression });
    }
  }

  /**
   * Indicates whether a reference is to a block's breaker.
   *
   * @param {VarRef} ref The reference.
   * @returns {boolean} Whether it is.
   */
  #isBreaker(ref) {
    if (!ref.name.startsWith(Completion.#BREAKER_PREFIX)) {
      return false;
    }

    if (this.#breakerRefs === null) {
      this.#breakerRefs = new WeakSet();
      Completion.#addBreakerRefs(this.#root, null, this.#breakerRefs);
    }

    return this.#breakerRefs.has(ref);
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
   * Adds the references in a node which are to a block's breaker to a set of
   * them.
   *
   * This keeps only the names which breakers have, so that it makes a scope of
   * few of the nodes which bind something.
   *
   * @param {FlanNode} node The node.
   * @param {?Scope} scope What binds such names around it.
   * @param {WeakSet<VarRef>} refs The set, added to.
   */
  static #addBreakerRefs(node, scope, refs) {
    AstWalk.firstOf(node, null, null, null, (n) => {
      if (n.kind === 'varRef') {
        if (Completion.#isBreakerIn(n.name, scope)) {
          refs.add(n);
        }

        return null;
      } else if (!Completion.#bindsSuchName(n)) {
        return null;
      }

      Completion.#addBreakerRefsWithin(n, scope, refs);
      return AstWalk.SKIP;
    });
  }

  /**
   * Does what {@link #addBreakerRefs} does, for the parts of a node which binds
   * a name such as breakers have. Each part is in the scope which it is
   * evaluated in.
   *
   * @param {*} node The node.
   * @param {?Scope} scope What binds such names around it.
   * @param {WeakSet<VarRef>} refs The set, added to.
   */
  static #addBreakerRefsWithin(node, scope, refs) {
    let   inner   = scope;
    const declare = (/** @type {ReadonlyArray<?string>} */ names) => {
      for (const name of names) {
        if (name?.startsWith(Completion.#BREAKER_PREFIX)) {
          inner = { name, isBreaker: false, parent: inner };
        }
      }
    };
    const add     = (/** @type {ReadonlyArray<?FlanNode>} */ parts,
        /** @type {?Scope} */ around) => {
      for (const part of parts) {
        if (part !== null) {
          Completion.#addBreakerRefs(part, around, refs);
        }
      }
    };

    switch (node.kind) {
      case 'block': {
        if (node.breakerName !== null) {
          inner = { name: node.breakerName, isBreaker: true, parent: inner };
        }

        // Each variable is in scope after its own declaration.
        for (const v of node.vars) {
          add([v.guard, v.expr], inner);
          declare([v.name]);
        }

        declare(node.funcs.map(Completion.#nameOf));
        add([...node.funcs, ...node.statements, node.result], inner);
        break;
      }

      case 'class': {
        const vars = [...node.instanceVars, ...node.staticVars];

        add([node.superclass], scope);
        declare(Completion.#namesOf(node));
        add([
          ...vars.map((/** @type {ClassVar} */ v) => v.guard),
          node.instanceConstructor, ...node.instanceMethods,
          ...node.instanceFuncs, node.staticConstructor, ...node.staticMethods,
          ...node.staticFuncs
        ], inner);
        break;
      }

      case 'function': {
        // The guards are outside of the function's scope.
        add([...node.args.map((/** @type {*} */ a) => a.guard),
          node.resultGuardRef], scope);
        declare(Completion.#namesOf(node));
        add([node.expr], inner);
        break;
      }

      case 'program': {
        declare(node.importedNames);
        add([node.body], inner);
        break;
      }

      case 'try': {
        add([node.body, node.finally], scope);
        declare([node.catchName]);
        add([node.handler], inner);
        break;
      }
    }
  }

  /**
   * Indicates whether a node binds a name such as breakers have.
   *
   * @param {*} node The node.
   * @returns {boolean} Whether it does.
   */
  static #bindsSuchName(node) {
    return Completion.#namesOf(node)
      .some((name) => name?.startsWith(Completion.#BREAKER_PREFIX));
  }

  /**
   * Indicates whether a statement is an assignment, or the block which a
   * definition after a statement begins, for the rest of the text's block. Such
   * a block starts where its first definition does, and not at a `{`.
   *
   * @param {*} statement The statement.
   * @returns {boolean} Whether it is.
   */
  static #isDefinition(statement) {
    if (statement.kind !== 'block') {
      return statement.kind === 'varSet';
    }

    const first = statement.vars[0] ?? statement.funcs[0] ?? null;

    return (first !== null) && (first.span?.start === statement.span?.start);
  }

  /**
   * Indicates whether a name refers to a breaker.
   *
   * @param {string} name The name.
   * @param {?Scope} scope What binds such names around the reference.
   * @returns {boolean} Whether it does.
   */
  static #isBreakerIn(name, scope) {
    for (let at = scope; at !== null; at = at.parent) {
      if (at.name === name) {
        return at.isBreaker;
      }
    }

    return false;
  }

  /**
   * Gets the name which a node declares.
   *
   * @param {{ name: ?string }} node The node.
   * @returns {?string} The name, or `null` if it declares none.
   */
  static #nameOf(node) {
    return node.name;
  }

  /**
   * Gets the names which a node binds for what is in it.
   *
   * @param {*} node The node.
   * @returns {ReadonlyArray<?string>} The names, with `null` for each
   *   declaration without one.
   */
  static #namesOf(node) {
    const nameOf = Completion.#nameOf;

    switch (node.kind) {
      case 'block': {
        return [node.breakerName, ...node.vars.map(nameOf),
          ...node.funcs.map(nameOf)];
      }

      case 'class': {
        return [node.name, ...node.instanceVars.map(nameOf),
          ...node.instanceFuncs.map(nameOf), ...node.staticVars.map(nameOf),
          ...node.staticFuncs.map(nameOf)];
      }

      case 'function': {
        return node.bindsOwnName
          ? [node.name, ...node.args.map(nameOf)]
          : node.args.map(nameOf);
      }

      case 'program': {
        return node.importedNames;
      }

      case 'try': {
        return [node.catchName];
      }

      default: {
        return [];
      }
    }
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
   * Gets where a statement which has a span starts.
   *
   * @param {*} statement The statement.
   * @returns {number} Where.
   */
  static #startOf(statement) {
    return statement.span.start;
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
