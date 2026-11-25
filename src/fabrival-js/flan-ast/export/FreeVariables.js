import { FabrivalArgumentError, FabrivalInternalError } from '@this/error';

/** @typedef {import('#x/Access').Access} Access */
/** @typedef {import('#x/Construction').Construction} Construction */
/** @typedef {import('#x/Declaration').Declaration} Declaration */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Part').Part} Part */
/** @typedef {import('#x/Spread').Spread} Spread */
/** @typedef {import('#x/VoidEntry').VoidEntry} VoidEntry */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */
/** @typedef {import('#x/Expression').Expression} Expression */
/** @typedef {import('#x/Program').Program} Program */
/** @typedef {import('#x/Variable').Variable} Variable */

/**
 * @typedef {Access|Construction|Declaration|Expression|Literal|Part|Program
 *   |Spread|Variable|VoidEntry|VoidWrangler} FlanNode
 * A node of a parsed program or expression.
 */

/**
 * The analysis of which variables a parsed program or expression refers to:
 * the names that the environment it is evaluated in must bind. For an
 * expression, those are the names of the variables it refers to, directly,
 * inside parentheses, inside a construction, in arguments (a method call's or
 * a call's arguments, or a bracket form's key), or in a `void` wrangler. For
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
   * @type {Map<string, Variable>} The first occurrence of each variable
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
      case 'access': {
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
          // A run of holes is a plain number, and a literal key a plain
          // string; neither refers to a variable.
          if ((typeof part === 'object') && (part !== null)) {
            this.#add(part);
          }
        }
        break;
      }

      case 'declaration':
      case 'part':
      case 'spread': {
        this.#add(node.expression);
        break;
      }

      case 'expression': {
        this.#add(node.primary);

        for (const access of node.accesses) {
          this.#add(access);
        }
        break;
      }

      case 'literal':
      case 'voidEntry': {
        break;
      }

      case 'program': {
        this.#addProgram(node);
        break;
      }

      case 'variable': {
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

      if (statement.kind === 'declaration') {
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
   * @returns {ReadonlyArray<Variable>} The variable nodes, one per name, in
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
   * @returns {Map<string, Variable>} The variable nodes, by name, in order.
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
