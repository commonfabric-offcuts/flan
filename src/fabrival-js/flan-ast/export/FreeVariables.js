import { FabrivalArgError, FabrivalInternalError } from '@this/error';

import { VarRef } from '#x/VarRef';

/** @typedef {import('#x/Apply').Apply} Apply */
/** @typedef {import('#x/Block').Block} Block */
/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/Function').Function} FlanFunction */
/** @typedef {import('#x/FunctionDefs').FunctionDefs} FunctionDefs */
/** @typedef {import('#x/If').If} If */
/** @typedef {import('#x/Intrinsics').Intrinsics} Intrinsics */
/** @typedef {import('#x/IsVoid').IsVoid} IsVoid */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Loop').Loop} Loop */
/**
 * @typedef {import('#x/StatementSequence').StatementSequence}
 * StatementSequence
 */
/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/VarSet').VarSet} VarSet */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */

/**
 * @typedef {Apply|Block|Call|FlanFunction|FunctionDefs|If|Intrinsics|IsVoid
 *   |Literal|Loop|StatementSequence|VarDef|VarRef|VarSet|VoidWrangler}
 *   FlanNode
 * A node of a parsed program or expression.
 */

/**
 * The analysis of which variables a parsed program or expression refers to:
 * the names that the environment it is evaluated in must bind. For an
 * expression, those are the names of the variables it refers to, anywhere in
 * it: in a call's target or arguments, or in a `void` wrangler. For a
 * program, they are each name which a statement refers to with no
 * declaration of it in a statement before that one (a declaration's own
 * expression is before its binding, so a name it refers to is one of these
 * unless an earlier statement declares it; a run of function definitions
 * binds its names in its own functions too), which is Flan's scoping rule
 * applied to the text alone. Get their names with {@link FreeVariables.of},
 * or the first occurrence of each, as a variable node (with the span of
 * where it is written, if it has one), with
 * {@link FreeVariables.occurrencesOf}; each makes an instance to gather them
 * in.
 */
export class FreeVariables {
  /**
   * @type {Map<string, VarRef>} The first occurrence of each variable
   * gathered so far, by name, in order.
   */
  #variables = new Map();

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Adds the names a node refers to, in order of first appearance, to those
   * gathered so far, applying the scoping rule to a program's statements.
   *
   * @param {FlanNode} node The node.
   */
  #add(node) {
    switch (node.kind) {
      case 'apply': {
        this.#add(node.target);
        this.#add(node.args);

        if (node.keywords !== null) {
          this.#add(node.keywords);
        }

        break;
      }

      case 'block': {
        if (node.breaker === null) {
          this.#addBlock(node);
        } else {
          // The breaker's name is bound in the block only.
          const inner = new FreeVariables();

          inner.#addBlock(node);

          for (const [name, variable] of inner.#variables) {
            if ((name !== node.breaker) && !this.#variables.has(name)) {
              this.#variables.set(name, variable);
            }
          }
        }
        break;
      }

      case 'call': {
        this.#add(node.target);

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

      case 'function': {
        // The parameters, and the function's own name, are bound in its
        // expression only.
        const inner = new FreeVariables();
        const bound = new Set(node.params.map((p) => p.name));

        if (node.name !== null) {
          bound.add(node.name);
        }

        inner.#add(node.expr);

        for (const [name, variable] of inner.#variables) {
          if (!bound.has(name) && !this.#variables.has(name)) {
            this.#variables.set(name, variable);
          }
        }
        break;
      }

      case 'functionDefs': {
        // The names the run binds are bound in its functions, all of them.
        const inner = new FreeVariables();
        const bound = new Set(node.names);

        for (const f of node.functions) {
          inner.#add(f);
        }

        for (const [name, variable] of inner.#variables) {
          if (!bound.has(name) && !this.#variables.has(name)) {
            this.#variables.set(name, variable);
          }
        }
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

      case 'varDef': {
        this.#add(node.expr);
        break;
      }

      case 'intrinsics':
      case 'literal': {
        break;
      }

      case 'statementSequence': {
        this.#addScope(node.statements, null);
        break;
      }

      case 'varRef': {
        if (!this.#variables.has(node.name)) {
          this.#variables.set(node.name, node);
        }
        break;
      }

      case 'varSet': {
        // An assignment refers to its variable, as a reference does, and to
        // what its expression refers to.
        this.#add(node.expr);

        if (!this.#variables.has(node.name)) {
          this.#variables.set(node.name, VarRef.of(node.name, node.span));
        }
        break;
      }

      case 'voidWrangler': {
        for (const operand of node.operands) {
          this.#add(operand);
        }
        break;
      }

      default: {
        throw FabrivalInternalError.unexpectedNodeKind(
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
      const inner = new FreeVariables();

      inner.#add(part);

      for (const [name, variable] of inner.#variables) {
        if (!declared.has(name) && !this.#variables.has(name)) {
          this.#variables.set(name, variable);
        }
      }
    };

    for (const v of node.vars) {
      addPart(v.expr);
      declared.add(v.name);
    }

    for (const f of node.funcs) {
      declared.add(/** @type {string} */ (f.name));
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

  /**
   * Adds the names a statement sequence's statements refer to: each
   * statement's, and the result's, but for those a statement before it in
   * the scope declares.
   *
   * @param {ReadonlyArray<FlanNode>} statements The statements, in order.
   * @param {?FlanNode} result The result, or `null` for none.
   */
  #addScope(statements, result) {
    const declared = new Set();
    const parts    = (result === null) ? statements : [...statements, result];

    for (const part of parts) {
      const inner = new FreeVariables();

      inner.#add(part);

      for (const [name, variable] of inner.#variables) {
        if (!declared.has(name) && !this.#variables.has(name)) {
          this.#variables.set(name, variable);
        }
      }

      if (part.kind === 'varDef') {
        declared.add(part.name);
      } else if (part.kind === 'functionDefs') {
        for (const name of part.names) {
          declared.add(name);
        }
      }
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<never>} Empty, for a node which refers to none. */
  static #NO_VARIABLES = Object.freeze([]);

  /**
   * Gets the names of the variables a parsed program or expression (or any
   * node of one) refers to, as the class header describes them, each once,
   * in order of first appearance.
   *
   * @param {FlanNode} node The node.
   * @returns {ReadonlyArray<string>} The names; frozen.
   */
  static of(node) {
    const variables = FreeVariables.#gather(node);

    return (variables.size === 0)
      ? FreeVariables.#NO_VARIABLES
      : Object.freeze([...variables.keys()]);
  }

  /**
   * Gets the first occurrence of each variable a parsed program or expression
   * (or any node of one) refers to, as {@link #of} gets their names: the
   * variable node, as the parser made it, with the span of where it is
   * written if it has one.
   *
   * @param {FlanNode} node The node.
   * @returns {ReadonlyArray<VarRef>} The variable nodes, one per name, in
   *   the order {@link #of} gives the names; frozen.
   */
  static occurrencesOf(node) {
    const variables = FreeVariables.#gather(node);

    return (variables.size === 0)
      ? FreeVariables.#NO_VARIABLES
      : Object.freeze([...variables.values()]);
  }

  /**
   * Gathers the first occurrence of each variable a node refers to.
   *
   * @param {FlanNode} node The node.
   * @returns {Map<string, VarRef>} The variable nodes, by name, in order.
   */
  static #gather(node) {
    if (typeof node?.kind !== 'string') {
      throw FabrivalArgError.mustBe('node', 'a node of a parsed program');
    }

    const result = new FreeVariables();

    result.#add(node);

    return result.#variables;
  }

  static {
    Object.freeze(this);
  }
}
