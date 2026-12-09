import { FlanArgError, FlanInternalError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Class } from '#x/Class';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#x/Apply').Apply} Apply */
/** @typedef {import('#x/Block').Block} Block */
/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/Function').Function} FlanFunction */
/** @typedef {import('#x/If').If} If */
/** @typedef {import('#x/Import').Import} Import */
/** @typedef {import('#x/Intrinsics').Intrinsics} Intrinsics */
/** @typedef {import('#x/IsVoid').IsVoid} IsVoid */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Loop').Loop} Loop */
/** @typedef {import('#x/Program').Program} Program */
/** @typedef {import('#x/StaticRef').StaticRef} StaticRef */
/** @typedef {import('#x/Super').Super} Super */
/** @typedef {import('#x/SuperConstruct').SuperConstruct} SuperConstruct */
/** @typedef {import('#x/Throw').Throw} Throw */
/** @typedef {import('#x/Try').Try} Try */
/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/VarSet').VarSet} VarSet */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */

/**
 * @typedef {Apply|Block|Call|Class|FlanFunction|If|Import|Intrinsics|IsVoid
 *   |Literal|Loop|Program|StaticRef|Super|SuperConstruct|Throw|Try|VarDef
 *   |VarRef|VarSet|VoidWrangler}
 *   FlanNode
 * A node of a parsed program or expression.
 */

/**
 * The analysis of which variables a parsed program or expression refers to: the
 * names that the environment it is evaluated in must bind. For an expression,
 * those are the names of the variables it refers to, anywhere in it: in a
 * call's target or arguments, or in a `void` wrangler, but for those a block or
 * function inside it binds by Flan's scoping rule (a block's variable
 * definition sees those before it; its functions, and its statements and
 * result, see all of its names; a function's parameters, and its own name, are
 * bound in its expression; a program's imports are bound in its body),
 * applied to the text alone. Get their names with
 * {@link FreeVariables.of}, or the first occurrence of each, as a variable node
 * (with the span of where it is written, if it has one), with {@link
 * FreeVariables.occurrencesOf}; each makes an instance to gather them in.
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
   * gathered so far, applying the scoping rule to the blocks and functions in
   * it.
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

      case 'class': {
        // In a class's code, `this`, `class` (the target of the calls
        // `class.<name>`, which `ClassChecks` says what of the class's code
        // may make and what they may reach), the instance variables, the
        // helper functions, the static variables, and the static helper
        // functions are bound; the class's own name is bound where its
        // statement is (among a block's `funcs`).
        // Its superclass expression is outside its code, in the scope around
        // the class statement; in its code, `super` is bound too (to its
        // superclass, which `ClassChecks` says what of the class's code may
        // use, and how).
        this.#add(node.superclass);

        const inner = new FreeVariables();
        const bound = new Set([Class.THIS_NAME, Class.KEYWORD, Class.SUPER_NAME,
          ...node.instanceVars.map((v) => v.name),
          ...node.instanceFuncs.map((f) => /** @type {string} */ (f.name)),
          ...node.staticVars.map((v) => v.name),
          ...node.staticFuncs.map((f) => /** @type {string} */ (f.name))]);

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
          const inner = new FreeVariables();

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
        // The names the imports bind are bound in the body.
        const inner = new FreeVariables();
        const bound = new Set(node.importedNames);

        inner.#add(node.body);

        for (const [name, variable] of inner.#variables) {
          if (!bound.has(name) && !this.#variables.has(name)) {
            this.#variables.set(name, variable);
          }
        }
        break;
      }

      case 'varDef': {
        this.#add(node.expr);
        break;
      }

      case 'import':
      case 'intrinsics':
      case 'literal': {
        // An import refers to no variable: it binds names, which its
        // program's body sees.
        break;
      }

      case 'varRef': {
        if (!this.#variables.has(node.name)) {
          this.#variables.set(node.name, node);
        }
        break;
      }

      case 'staticRef': {
        this.#add(node.target);
        break;
      }

      case 'super':
      case 'superConstruct': {
        // Each refers to `super`, the binding of a class's superclass in its
        // code (which no text can write as a name, `super` being reserved).
        if (!this.#variables.has(Class.SUPER_NAME)) {
          this.#variables.set(Class.SUPER_NAME,
            VarRef.of(Class.SUPER_NAME, node.span));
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
   * Gets every name a parsed program or expression (or any node of one)
   * uses, free or not: the names of its references and assignments, and
   * those it declares (variables, functions, classes and their members,
   * parameters, breakers, catch names), in nested functions and classes
   * too. A name the parser makes up for a node it writes in (a renamed
   * parameter, say) is one not among these, so that it neither hides nor is
   * hidden by one the text has.
   *
   * @param {FlanNode} node The node.
   * @returns {Set<string>} The names.
   */
  static namesUsedIn(node) {
    /** @type {Set<string>} */
    const names = new Set();
    const add   = (/** @type {*} */ name) => {
      if (typeof name === 'string') {
        names.add(name);
      }
    };

    AstWalk.firstOf(node, null, null, null, (/** @type {*} */ n) => {
      switch (n.kind) {
        case 'varRef':
        case 'varSet': {
          add(n.name);
          break;
        }

        case 'block': {
          add(n.breaker);

          for (const v of n.vars) {
            add(v.name);
          }

          break;
        }

        case 'function': {
          add(n.name);

          for (const p of n.params) {
            add(p.name);
          }

          break;
        }

        case 'class': {
          add(n.name);

          for (const v of [...n.instanceVars, ...n.staticVars]) {
            add(v.name);
          }

          break;
        }

        case 'try': {
          add(n.catchName);
          break;
        }
      }

      return null;
    });

    return names;
  }

  /**
   * Gathers the first occurrence of each variable a node refers to.
   *
   * @param {FlanNode} node The node.
   * @returns {Map<string, VarRef>} The variable nodes, by name, in order.
   */
  static #gather(node) {
    if (typeof node?.kind !== 'string') {
      throw FlanArgError.mustBe('node', 'a node of a parsed program');
    }

    const result = new FreeVariables();

    result.#add(node);

    return result.#variables;
  }

  static {
    Object.freeze(this);
  }
}
