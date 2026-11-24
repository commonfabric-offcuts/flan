import { FabrivalArgumentError, FabrivalInternalError } from '@this/error';

/** @typedef {import('#p/Access').Access} Access */
/** @typedef {import('#p/Construction').Construction} Construction */
/** @typedef {import('#p/Declaration').Declaration} Declaration */
/** @typedef {import('#p/Literal').Literal} Literal */
/** @typedef {import('#p/Part').Part} Part */
/** @typedef {import('#p/Spread').Spread} Spread */
/** @typedef {import('#p/VoidEntry').VoidEntry} VoidEntry */
/** @typedef {import('#p/VoidWrangler').VoidWrangler} VoidWrangler */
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
 * applied to the text alone. Get them with {@link FreeVariables.of}, which
 * makes an instance to gather them in.
 */
export class FreeVariables {
  /** @type {Set<string>} The names gathered so far, in order. */
  #names = new Set();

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
        this.#names.add(node.name);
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

      for (const name of inner.#names) {
        if (!declared.has(name)) {
          this.#names.add(name);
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

  /** @type {ReadonlyArray<string>} Empty, for a node which refers to none. */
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
    if (typeof node?.kind !== 'string') {
      throw FabrivalArgumentError.mustBe('node', 'a node of a parsed program');
    }

    const result = new FreeVariables();

    result.#add(node);

    return (result.#names.size === 0)
      ? FreeVariables.#NO_VARIABLES
      : Object.freeze([...result.#names]);
  }

  static {
    Object.freeze(this);
  }
}
