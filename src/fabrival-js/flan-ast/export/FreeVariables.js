import { FabrivalArgumentError, FabrivalInternalError } from '@this/error';

/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/Construction').Construction} Construction */
/** @typedef {import('#x/Holes').Holes} Holes */
/** @typedef {import('#x/Intrinsics').Intrinsics} Intrinsics */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Program').Program} Program */
/** @typedef {import('#x/Spread').Spread} Spread */
/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/VarRef').VarRef} VarRef */
/** @typedef {import('#x/VoidEntry').VoidEntry} VoidEntry */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */

/**
 * @typedef {Call|Construction|Holes|Intrinsics|Literal|Program|Spread|VarDef
 *   |VarRef|VoidEntry|VoidWrangler} FlanNode
 * A node of a parsed program or expression.
 */

/**
 * The analysis of which variables a parsed program or expression refers to:
 * the names that the environment it is evaluated in must bind. For an
 * expression, those are the names of the variables it refers to, anywhere in
 * it: in a call's target or arguments, inside a construction, or in a `void`
 * wrangler. For
 * a program, they are each name which a statement refers to with no
 * declaration of it in a statement before that one (a declaration's own
 * expression is before its binding, so a name it refers to is one of these
 * unless an earlier statement declares it), which is Flan's scoping rule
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
      case 'call': {
        this.#add(node.target);

        if (!node.argsAreLiterals) {
          for (const arg of node.args) {
            this.#add(arg);
          }
        }
        break;
      }

      case 'construction': {
        const parts = (node.type === 'record') ? node.parts.flat() : node.parts;

        for (const part of parts) {
          // A literal key is a plain string, which refers to no variable.
          if (typeof part === 'object') {
            this.#add(part);
          }
        }
        break;
      }

      case 'holes': {
        this.#add(node.count);
        break;
      }

      case 'varDef':
      case 'spread': {
        this.#add(node.expression);
        break;
      }

      case 'intrinsics':
      case 'literal':
      case 'voidEntry': {
        break;
      }

      case 'program': {
        this.#addProgram(node);
        break;
      }

      case 'varRef': {
        if (!this.#variables.has(node.name)) {
          this.#variables.set(node.name, node);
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
   * Adds the names a program refers to: each statement's, but for those a
   * statement before it declares.
   *
   * @param {Program} program The program.
   */
  #addProgram(program) {
    const declared = new Set();

    for (const statement of program.statements) {
      const inner = new FreeVariables();

      inner.#add(statement);

      for (const [name, variable] of inner.#variables) {
        if (!declared.has(name) && !this.#variables.has(name)) {
          this.#variables.set(name, variable);
        }
      }

      if (statement.kind === 'varDef') {
        declared.add(statement.name);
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
      throw FabrivalArgumentError.mustBe('node', 'a node of a parsed program');
    }

    const result = new FreeVariables();

    result.#add(node);

    return result.#variables;
  }

  static {
    Object.freeze(this);
  }
}
