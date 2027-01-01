import { FlanArgError, FlanInternalError } from '@this/error';

import { Class } from '#x/Class';
import { UniversalPrelude } from '#x/UniversalPrelude';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#x/Arg').Arg} Arg */
/** @typedef {import('#x/Block').Block} Block */
/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/Function').Function} FlanFunction */
/** @typedef {import('#x/GuardCheck').GuardCheck} GuardCheck */
/** @typedef {import('#x/If').If} If */
/** @typedef {import('#x/VarId').Id} Id */
/** @typedef {import('#x/Import').Import} Import */
/** @typedef {import('#x/Intrinsics').Intrinsics} Intrinsics */
/** @typedef {import('#x/IsVoid').IsVoid} IsVoid */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Loop').Loop} Loop */
/** @typedef {import('#x/Message').Message} Message */
/** @typedef {import('#x/ModuleExport').ModuleExport} ModuleExport */
/** @typedef {import('#x/OptionalGuard').OptionalGuard} OptionalGuard */
/** @typedef {import('#x/Program').Program} Program */
/** @typedef {import('#x/StaticRef').StaticRef} StaticRef */
/** @typedef {import('#x/Super').Super} Super */
/** @typedef {import('#x/SuperConstruct').SuperConstruct} SuperConstruct */
/** @typedef {import('#x/Throw').Throw} Throw */
/** @typedef {import('#x/Try').Try} Try */
/** @typedef {import('#x/ClassVar').ClassVar} ClassVar */
/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/VarSet').VarSet} VarSet */
/** @typedef {import('#x/VoidGuard').VoidGuard} VoidGuard */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */

/**
 * @typedef {Arg|Block|Call|Class|ClassVar|FlanFunction|GuardCheck|If|Import
 *   |Intrinsics|IsVoid|Literal|Loop|Message|ModuleExport|OptionalGuard|Program
 *   |StaticRef|Super|SuperConstruct|Throw|Try|VarDef|VarRef|VarSet|VoidGuard
 *   |VoidWrangler} FlanNode
 * A node of a parsed program or expression.
 */

/**
 * The analysis of which variables a parsed program or expression refers to: the
 * names that the environment it is evaluated in must bind. For an expression,
 * those are the names of the variables it refers to, anywhere in it: in a
 * call's target or arguments, or in a `void` wrangler, but for those a block or
 * function inside it binds by Flan's scoping rule (a block's variable
 * definition sees those before it; its functions, and its statements and
 * result, see all of its names; a function's declared arguments, and its own
 * name, are
 * bound in its expression; a program's imports are bound in its body),
 * applied to the text alone. Get their names with
 * {@link FreeVariables.of}, or the first occurrence of each, as a variable node
 * (with the span of where it is written, if it has one), with {@link
 * FreeVariables.occurrencesOf}; each makes an instance to gather them in.
 */
export class FreeVariables {
  /**
   * @type {Map<Id|symbol, VarRef>} The first occurrence of each variable
   * gathered so far, by id, in order; and of `super`, by
   * {@link FreeVariables.#SUPER}, since it is not a variable.
   */
  #variables = new Map();

  /** @type {?ReadonlySet<FlanNode>} The references to pass over, if any. */
  #except;

  /**
   * Constructs an instance.
   *
   * @param {?ReadonlySet<FlanNode>} [except] The references to pass over, or
   *   `null` (the default) for none.
   */
  constructor(except = null) {
    this.#except = except;
  }

  //
  // Instance members
  //

  /**
   * Adds the names a node refers to, in order of first appearance, to those
   * gathered so far, applying the scoping rule to the blocks and functions in
   * it.
   *
   * @param {FlanNode} node The node.
   */
  #add(node) {
    switch (node.kind) {
      case 'block': {
        if (node.breakerId === null) {
          this.#addBlock(node);
        } else {
          // The breaker is bound in the block only.
          const inner = new FreeVariables(this.#except);

          inner.#addBlock(node);

          for (const [id, variable] of inner.#variables) {
            if ((id !== node.breakerId) && !this.#variables.has(id)) {
              this.#variables.set(id, variable);
            }
          }
        }
        break;
      }

      case 'call': {
        this.#add(node.target);
        this.#add(node.message);
        break;
      }

      case 'message': {
        if (!node.argsAreLiterals) {
          for (const arg of node.args) {
            this.#add(arg);
          }
        }

        const { keywords } = node;

        if (keywords !== null) {
          // The keyword arguments' expressions, the odd elements of the
          // pairs, in the order written.
          for (let i = 1; i < keywords.length; i += 2) {
            this.#add(/** @type {*} */ (keywords[i]));
          }
        }
        break;
      }

      case 'class': {
        // In a class's code, `this`, `class` (the target of the calls
        // `class.<name>`; see `ClassChecks` for which of the class's code may
        // make those, and what they may reach), the instance variables, the
        // helper functions, the static variables, and the static helper
        // functions are bound; and so is the class's own name, if it has
        // one, as a function's is in its expression, besides where a class
        // statement binds it (among a block's `funcs`).
        // Its superclass expression is outside its code, in the scope around
        // the class statement; in its code, `super` reaches its superclass (see
        // `ClassChecks` for which of the class's code may use it, and how).
        this.#add(node.superclass);

        const inner = new FreeVariables(this.#except);
        /** @type {Set<Id|symbol>} */
        const bound = new Set([VarId.THIS, VarId.CLASS,
          FreeVariables.#SUPER,
          ...((node.id === null) ? [] : [node.id]),
          ...node.instanceVars.map((v) => v.id),
          ...node.instanceFuncs.map((f) => /** @type {string} */ (f.id)),
          ...node.staticVars.map((v) => v.id),
          ...node.staticFuncs.map((f) => /** @type {string} */ (f.id))]);

        for (const v of [...node.instanceVars, ...node.staticVars]) {
          if (v.guard !== null) {
            inner.#add(v.guard);
          }
        }

        for (const ctor of [node.instanceConstructor,
          node.staticConstructor]) {
          inner.#add(ctor);
        }

        for (const m of [...node.instanceMethods, ...node.instanceFuncs,
          ...node.staticMethods, ...node.staticFuncs]) {
          inner.#add(m);
        }

        for (const [name, variable] of inner.#variables) {
          if (!bound.has(name) && !this.#variables.has(name)) {
            this.#variables.set(name, variable);
          }
        }
        break;
      }

      case 'function': {
        // Each argument's guard and the result guard resolve in the scope
        // around the function, not among its declared arguments or a function
        // expression's own name.
        for (const a of node.args) {
          if (a.guard !== null) {
            this.#add(a.guard);
          }
        }

        if (node.resultGuard !== null) {
          this.#add(node.resultGuard);
        }

        // The declared arguments (but for a placeholder, which binds no
        // name), and
        // the function's own name, if it binds one, are bound in its
        // expression only.
        const inner = new FreeVariables(this.#except);
        /** @type {Set<Id|symbol>} */
        const bound = new Set(node.args.flatMap((a) =>
          (a.id === null) ? [] : [a.id]));

        if (node.ownId !== null) {
          bound.add(node.ownId);
        }

        inner.#add(node.expr);

        for (const [name, variable] of inner.#variables) {
          if (!bound.has(name) && !this.#variables.has(name)) {
            this.#variables.set(name, variable);
          }
        }
        break;
      }

      case 'arg': {
        if (node.guard !== null) {
          this.#add(node.guard);
        }
        break;
      }

      case 'optionalGuard': {
        this.#add(node.guard);
        break;
      }

      case 'guardCheck': {
        this.#add(node.expr);
        this.#add(node.guard);
        break;
      }

      case 'if': {
        this.#add(node.test);
        this.#add(node.then);

        if (node.else !== null) {
          this.#add(node.else);
        }
        break;
      }

      case 'isVoid':
      case 'loop': {
        this.#add(node.expr);
        break;
      }

      case 'throw': {
        this.#add(node.problem);

        if (node.keywords !== null) {
          this.#add(node.keywords);
        }
        break;
      }

      case 'try': {
        // The catch name is bound in the handler only.
        this.#add(node.body);

        if (node.handler !== null) {
          const inner = new FreeVariables(this.#except);

          inner.#add(node.handler);

          for (const [name, variable] of inner.#variables) {
            if ((name !== node.catchName) && !this.#variables.has(name)) {
              this.#variables.set(name, variable);
            }
          }
        }

        if (node.finally !== null) {
          this.#add(node.finally);
        }
        break;
      }

      case 'program': {
        // The names the imports bind are bound in the body, and so is the
        // universal prelude's `intrinsics`, which is not an import.
        const inner = new FreeVariables(this.#except);
        /** @type {Set<Id|symbol>} */
        const bound = new Set(
          [...node.importedNames, UniversalPrelude.INTRINSICS_NAME]);

        inner.#add(node.body);

        for (const [name, variable] of inner.#variables) {
          if (!bound.has(name) && !this.#variables.has(name)) {
            this.#variables.set(name, variable);
          }
        }
        break;
      }

      case 'varDef': {
        if (node.guard !== null) {
          this.#add(node.guard);
        }
        this.#add(node.expr);
        break;
      }

      case 'import':
      case 'intrinsics':
      case 'literal':
      case 'moduleExport': {
        // An import refers to no variable: it binds names, which its
        // program's body sees. An export of a module does neither.
        break;
      }

      case 'varRef': {
        if (!this.#variables.has(node.id) && !this.#except?.has(node)) {
          this.#variables.set(node.id, node);
        }
        break;
      }

      case 'staticRef': {
        this.#add(node.target);
        break;
      }

      case 'super':
      case 'superConstruct': {
        if (!this.#variables.has(FreeVariables.#SUPER)) {
          this.#variables.set(FreeVariables.#SUPER,
            VarRef.of(Class.SUPER_KEYWORD, node.span));
        }

        if (node.kind === 'superConstruct') {
          this.#add(node.args);

          if (node.keywords !== null) {
            this.#add(node.keywords);
          }
        }
        break;
      }

      case 'varSet': {
        // An assignment refers to its variable, as a reference does, and to
        // what its expression refers to.
        this.#add(node.expr);

        if (!this.#variables.has(node.id)) {
          this.#variables.set(node.id, VarRef.of(node.id, node.span));
        }
        break;
      }

      case 'voidGuard': {
        break;
      }

      case 'voidWrangler': {
        for (const operand of node.operands) {
          this.#add(operand);
        }
        break;
      }

      default: {
        throw FlanInternalError.unexpectedNodeKind(
          /** @type {{ kind: string }} */ (node).kind);
      }
    }
  }

  /**
   * Adds the names a block's parts refer to, by its scoping rule: each
   * variable definition's expression's, but for the variables defined before
   * it; each function's, but for all of the block's variables and
   * functions; and each statement's, and the result's, but for all of the
   * block's names. (The breaker is for the caller to account for.)
   *
   * @param {Block} node The block.
   */
  #addBlock(node) {
    const declared = new Set();

    const addPart = (/** @type {FlanNode} */ part) => {
      const inner = new FreeVariables(this.#except);

      inner.#add(part);

      for (const [name, variable] of inner.#variables) {
        if (!declared.has(name) && !this.#variables.has(name)) {
          this.#variables.set(name, variable);
        }
      }
    };

    for (const v of node.vars) {
      if (v.guard !== null) {
        addPart(v.guard);
      }
      addPart(v.expr);
      declared.add(v.id);
    }

    for (const f of node.funcs) {
      declared.add(/** @type {string} */ (f.id));
    }

    for (const f of node.funcs) {
      addPart(f);
    }

    for (const statement of node.statements) {
      addPart(statement);
    }

    if (node.result !== null) {
      addPart(node.result);
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<never>} Empty, for a node which refers to none. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * @type {symbol} What stands for `super` among what a node refers to: a
   * `Super` or a `SuperConstruct`, which is that of the class whose code it is
   * in. It is not a name, since a variable may have any name at all, `super`
   * included.
   */
  static #SUPER = Symbol('FreeVariables.SUPER');

  /**
   * Gets the names of the variables a parsed program or expression (or any
   * node of one) refers to, as the class header describes them, each once,
   * in order of first appearance. What a `VarId` is the id of is not among
   * them, as it has no name (see {@link #occurrencesOf}).
   *
   * @param {FlanNode} node The node.
   * @returns {ReadonlyArray<string>} The names; frozen.
   */
  static of(node) {
    return FreeVariables.usesOf(node).names;
  }

  /**
   * Gets the first occurrence of each variable a parsed program or expression
   * (or any node of one) refers to, as {@link #of} gets their names, and of
   * each with a `VarId`, such as a breaker, which nothing around the reference
   * to it has: the variable node, as the parser made it, with the span of where
   * it is written if it has one.
   *
   * @param {FlanNode} node The node.
   * @param {?ReadonlySet<FlanNode>} [except] References to pass over, as if
   *   they were not there, or `null` (the default) for none.
   * @returns {ReadonlyArray<VarRef>} The variable nodes, one per id, in order
   *   of first appearance; frozen.
   */
  static occurrencesOf(node, except = null) {
    const variables = FreeVariables.#gather(node, except);

    variables.delete(FreeVariables.#SUPER);

    return (variables.size === 0)
      ? FreeVariables.#NO_VARIABLES
      : Object.freeze([...variables.values()]);
  }

  /**
   * Gets the names of the variables a node refers to, as {@link #of} does;
   * whether it refers to the class whose code it is in, by `class`; and whether
   * it refers to that one's superclass, by a `Super` or a `SuperConstruct`.
   * What is in the code of a class within the node refers to that one.
   *
   * @param {FlanNode} node The node.
   * @returns {{ names: ReadonlyArray<string>, usesClass: boolean,
   *   usesSuper: boolean }} The names, frozen, and whether it does each.
   */
  static usesOf(node) {
    const variables = FreeVariables.#gather(node);
    const usesClass = variables.has(VarId.CLASS);
    const usesSuper = variables.delete(FreeVariables.#SUPER);
    const names     = (variables.size === 0)
      ? FreeVariables.#NO_VARIABLES
      : Object.freeze(/** @type {Array<string>} */ (
        [...variables.keys()].filter((id) => typeof id === 'string')));

    return { names, usesClass, usesSuper };
  }

  /**
   * Gathers the first occurrence of each variable a node refers to, and of
   * `super`.
   *
   * @param {FlanNode} node The node.
   * @param {?ReadonlySet<FlanNode>} [except] As in {@link #occurrencesOf}.
   * @returns {Map<Id|symbol, VarRef>} The variable nodes, by id, in
   *   order, and that of `super`, by {@link FreeVariables.#SUPER}.
   */
  static #gather(node, except = null) {
    if (typeof node?.kind !== 'string') {
      throw FlanArgError.mustBe('node', 'a node of a parsed program');
    }

    const result = new FreeVariables(except);

    result.#add(node);

    return result.#variables;
  }

  static {
    Object.freeze(this);
  }
}
