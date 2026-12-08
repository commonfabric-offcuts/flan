import { FabricUserClass, FabricUserObject } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { AstWalk } from '#p/AstWalk';
import { Class } from '#x/Class';
import { FreeVariables } from '#x/FreeVariables';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * @typedef {{ message: string, span: ?FlanSpan,
 *   path: ?ReadonlyArray<string|number> }} ClassProblem
 * A rule of a class statement a tree breaks: the message, the span of where
 * (the nearest one), and the path from the tree's root to there. (Within
 * the checks, `path` is `null` while only finding, before a second walk
 * says where; see `firstOf`.)
 */

/**
 * @typedef {{ assigned: Set<string>, maybe: Set<string>, done: boolean }}
 *   AssignState
 * What the constructor has assigned at a point in it: the instance variables
 * assigned on every path to the point; those assigned on some path; and
 * whether no path reaches the point (every one has thrown).
 */

/**
 * The checks of class statements (`Class` nodes) which no single node can
 * make of itself, per the manual's page on Flan classes: what the parser
 * checks of a class's text, and the AST reader of a class given as data,
 * through one place. In brief:
 *
 * * A method's name is no instance variable's, no other method's, and none
 *   of the methods every object has; a helper function's is no instance
 *   variable's.
 * * A method named for a getter (`get <name>`) takes no parameters; one
 *   named for an operator (`op <operator>`) is one of the operators a class
 *   may define for its objects, with the parameters that operator passes
 *   where it passes a fixed number; and none is a class's own method (`op
 *   new`, `op instanceof from`, `op as from`).
 * * An instance variable's initializer uses only instance variables declared
 *   before it with initializers, and neither `this` nor a helper function.
 * * The constructor's parameters named like instance variables are those
 *   without initializers (which binding the argument assigns), and an
 *   optional one only an optional variable's (`const ?x`); nothing else in
 *   it declares an instance variable's name.
 * * Every instance variable without an initializer is assigned exactly once
 *   by the constructor, on every path through it: by a parameter, or by an
 *   assignment which is a statement of its body or of a block of an `if`
 *   there (nowhere else: not in a loop, a `try`, or a function inside it).
 *   An instance variable is not read, and neither `this` nor a helper
 *   function used, before it (or, for `this` and a helper, every one) is
 *   assigned.
 * * Nothing outside the constructor assigns an instance variable.
 * * A static method's name is no class variable's, no static helper
 *   function's, no other static method's, and none of the methods every
 *   class has; the static methods
 *   named for getters and operators follow the same rules as an object's,
 *   but for `op as from`, which a class may define (and which takes one
 *   argument).
 * * A class variable's initializer names no class variable declared after
 *   it, nor its own.
 * * The class's static code (its static methods, its static helper
 *   functions, and its class variables' initializers) names no instance
 *   variable or helper function, which are an object's; the rest of its
 *   code names no class variable or static helper function, which are the
 *   class's. Nothing assigns a class variable.
 * * A class-side reference, `class.<name>`, is made only in an object's
 *   code (not in the class's static code), and names a class variable, a
 *   static helper function, or a static method of the class; nothing
 *   assigns one. (One in the
 *   code of a class inside the class's is that class's.)
 */
export class ClassChecks {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {?Readonly<Set<string>>} The names of the methods every object has,
   * which a class's methods may not take. Made on first use.
   */
  static #universal = null;

  /**
   * @type {?Readonly<Set<string>>} The names of the methods every class has,
   * which a class's static methods may not take. Made on first use.
   */
  static #universalForClasses = null;

  /**
   * @type {ReadonlyMap<string, ?{ min: number, max: number }>} The
   * operators' methods a class may define for itself, with a static method,
   * beyond those it may define for its objects; as for
   * {@link #OBJECT_OPERATORS}.
   */
  static #CLASS_OPERATORS = new Map([
    ['op as from', { min: 1, max: 1 }]
  ]);

  /** @type {string} The prefix of the members of the model protocol. */
  static #MEMBER_PREFIX = '_model_';

  /** @type {string} The prefix of a getter's name in the model protocol. */
  static #GETTER_PREFIX = 'get ';

  /** @type {string} The prefix of an operator's method's name. */
  static #OPERATOR_PREFIX = 'op ';

  /**
   * @type {Readonly<Set<string>>} The operators' methods which are a class's
   * own (the class object's), which an object's methods may not be.
   */
  static #CLASS_SIDE_OPERATORS = new Set([
    'op new', 'op instanceof from', 'op as from'
  ]);

  /**
   * @type {ReadonlyMap<string, ?{ min: number, max: number }>} The
   * operators' methods a class may define for its objects, each with how
   * many positional parameters it takes where its operator passes a fixed
   * number of arguments (none of them a rest or keyword parameter), or
   * `null` where it does not: the bracket and slice forms, which take what
   * the class says, and a call, which takes anything.
   */
  static #OBJECT_OPERATORS = new Map([
    ['op ()',    null],
    ['op []',    null],
    ['op ?[]',   null],
    ['op [..]',  null],
    ['op [..!]', null],
    ['op as',    { min: 1, max: 1 }],
    ['op !',     { min: 0, max: 0 }],
    ['op +',     { min: 0, max: 1 }],
    ['op -',     { min: 0, max: 1 }],
    ['op ~',     { min: 0, max: 0 }],
    ['op *',     { min: 1, max: 1 }],
    ['op /',     { min: 1, max: 1 }],
    ['op %',     { min: 1, max: 1 }],
    ['op **',    { min: 1, max: 1 }],
    ['op <<',    { min: 1, max: 1 }],
    ['op >>',    { min: 1, max: 1 }],
    ['op &',     { min: 1, max: 1 }],
    ['op ^',     { min: 1, max: 1 }],
    ['op |',     { min: 1, max: 1 }]
  ]);

  /**
   * Finds the first rule of a class statement a tree breaks, depth first in
   * each node's field order.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static firstOf(root) {
    if (typeof root?.kind !== 'string') {
      throw FlanArgError.mustBe('root', 'a node of a parsed program');
    }

    // Find, making no paths for an error's sake (and keeping no names in
    // scope, which nothing outside a class needs); then, only if something
    // is found, walk again with paths, to say where.
    return (ClassChecks.#find(root, null) === null)
      ? null
      : ClassChecks.#find(root, []);
  }

  /**
   * Walks a tree for the first class statement which breaks a rule.
   *
   * @param {FlanNode} root The tree's root.
   * @param {?Array<string|number>} path The root's path (`[]`) when saying
   *   where, or `null` when only finding.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #find(root, path) {
    return ClassChecks.#walk(root, path, null, null,
      (node, at) => (node.kind === 'class')
        ? ClassChecks.#checkClass(/** @type {Class} */ (node), at)
        : null);
  }

  /**
   * Checks one class statement.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @returns {?ClassProblem} The first rule it breaks, or `null` if none.
   */
  static #checkClass(node, path) {
    const span    = node.span;
    const ivars   = new Map(node.vars.map((v) => [v.name, v]));
    const helpers = new Set(node.funcs.map((f) => /** @type {string} */ (
      f.name)));
    const problem = (/** @type {string} */ message,
        /** @type {?FlanSpan} */ where,
        /** @type {?ReadonlyArray<string|number>} */ at) =>
      ({ message, span: where ?? span, path: at });

    // The methods' and helper functions' names.
    const methodNames = new Set();

    for (const [i, m] of node.methods.entries()) {
      const name  = /** @type {string} */ (m.name);
      const shown = IdentifierUtil.nameTextOf(name);
      const at    = AstWalk.step(path, 'methods', i);

      if (methodNames.has(name)) {
        return problem(`Cannot define method \`${shown}\` twice.`, m.span, at);
      } else if (ivars.has(name)) {
        return problem(
          `Cannot name method \`${shown}\` like an instance variable.`,
          m.span, at);
      } else if (ClassChecks.#universalNames().has(name)) {
        return problem(`Cannot define method \`${shown}\`: every object has `
          + 'a method of that name.', m.span, at);
      }

      const kindProblem = ClassChecks.#methodKindProblemOf(m, shown, false);

      if (kindProblem !== null) {
        return problem(kindProblem, m.span, at);
      }

      methodNames.add(name);
    }

    for (const [i, f] of node.funcs.entries()) {
      const name = /** @type {string} */ (f.name);

      if (ivars.has(name)) {
        return problem(`Cannot name helper function \`${name}\` like an `
          + 'instance variable.', f.span, AstWalk.step(path, 'funcs', i));
      }
    }

    if (node.hasStatics) {
      const found = ClassChecks.#checkStatics(node, path);

      if (found !== null) {
        return found;
      }
    }

    const sidesFound = ClassChecks.#checkSides(node, path, ivars, helpers);

    if (sidesFound !== null) {
      return sidesFound;
    }

    // The initializers.
    const initialized = new Set();

    for (const [i, v] of node.vars.entries()) {
      if (v.expr !== undefined) {
        for (const ref of FreeVariables.occurrencesOf(v.expr)) {
          const name = ref.name;
          const at   = AstWalk.step(path, 'vars', i, 'expr');

          if (name === Class.THIS_NAME) {
            return problem('Cannot use `this` in an instance variable\'s '
              + 'initializer.', ref.span ?? v.expr.span, at);
          } else if (helpers.has(name)) {
            return problem(`Cannot use helper function \`${name}\` in an `
              + 'instance variable\'s initializer.', ref.span ?? v.expr.span,
            at);
          } else if (ivars.has(name) && !initialized.has(name)) {
            return problem(`Cannot use instance variable \`${name}\` in an `
              + 'initializer before it has a value.', ref.span ?? v.expr.span,
            at);
          }
        }

        initialized.add(v.name);
      }
    }

    // Nothing but the constructor assigns an instance variable.
    for (const [field, list] of
      /** @type {Array<[string, ReadonlyArray<FlanFunction>]>} */ (
        [['methods', node.methods], ['funcs', node.funcs],
          ['staticMethods', node.staticMethods],
          ['staticFuncs', node.staticFuncs]])) {
      for (const [i, f] of list.entries()) {
        const found = ClassChecks.#assignmentIn(f, AstWalk.step(path, field, i),
          ivars, 'Cannot assign to instance variable `%` outside the '
          + 'constructor.');

        if (found !== null) {
          return found;
        }
      }
    }

    return ClassChecks.#checkConstructor(node, path, ivars, helpers);
  }

  /**
   * Checks a class's static members: their names, and what the class
   * variables' initializers name (see the class's doc).
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #checkStatics(node, path) {
    const cvars        = new Set(node.classVars.map((v) => v.name));
    const staticFuncs  = new Set(node.staticFuncs.map((f) =>
      /** @type {string} */ (f.name)));
    const problem      = (/** @type {string} */ message,
        /** @type {?FlanSpan} */ where,
        /** @type {?ReadonlyArray<string|number>} */ at) =>
      ({ message, span: where ?? node.span, path: at });
    const methodNames  = new Set();

    for (const [i, m] of node.staticMethods.entries()) {
      const name  = /** @type {string} */ (m.name);
      const shown = IdentifierUtil.nameTextOf(name);
      const at    = AstWalk.step(path, 'staticMethods', i);

      if (methodNames.has(name)) {
        return problem(`Cannot define static method \`${shown}\` twice.`,
          m.span, at);
      } else if (cvars.has(name)) {
        return problem(
          `Cannot name static method \`${shown}\` like a class variable.`,
          m.span, at);
      } else if (staticFuncs.has(name)) {
        // One name, one member, as a class-side reference names it.
        return problem(`Cannot name static method \`${shown}\` like a `
          + 'static helper function.', m.span, at);
      } else if (ClassChecks.#universalClassNames().has(name)) {
        return problem(`Cannot define static method \`${shown}\`: every `
          + 'class has a method of that name.', m.span, at);
      }

      const kindProblem = ClassChecks.#methodKindProblemOf(m, shown, true);

      if (kindProblem !== null) {
        return problem(kindProblem, m.span, at);
      }

      methodNames.add(name);
    }

    // The class variables' initializers name no class variable not yet
    // initialized.
    const initialized = new Set();

    for (const [i, v] of node.classVars.entries()) {
      const expr  = /** @type {*} */ (v.expr);
      const found = ClassChecks.#walk(expr,
        AstWalk.step(path, 'classVars', i, 'expr'), new Set(),
        expr.span ?? node.span,
        (n, at, sh, where) =>
          ((n.kind === 'varRef') && cvars.has(n.name)
            && !initialized.has(n.name)
            && !(/** @type {Set<string>} */ (sh)).has(n.name))
            ? problem(`Cannot use class variable \`${n.name}\` in an `
              + 'initializer before it has a value.', n.span ?? where, at)
            : null);

      if (found !== null) {
        return found;
      }

      initialized.add(v.name);
    }

    return null;
  }

  /**
   * Checks what each side of a class's code names of the other's (see the
   * class's doc): the class's static code (its static members) and the
   * rest of its code, an object's; including the class-side references
   * (`class.<name>`) the class's own code makes, not counting those a
   * class inside it makes, which are that class's.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {ReadonlyMap<string, import('#x/Class').ClassVar>} ivars The
   *   instance variables, by name.
   * @param {Readonly<Set<string>>} helpers The helper functions' names.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #checkSides(node, path, ivars, helpers) {
    const cvars       = new Set(node.classVars.map((v) => v.name));
    const staticFuncs = new Set(node.staticFuncs.map((f) =>
      /** @type {string} */ (f.name)));
    const staticMeths = new Set(node.staticMethods.map((m) =>
      /** @type {string} */ (m.name)));
    const problem     = (/** @type {string} */ message,
        /** @type {?FlanSpan} */ where,
        /** @type {?ReadonlyArray<string|number>} */ at) =>
      ({ message, span: where ?? node.span, path: at });

    // What each side's code names of the other's.
    /** @type {Map<string, string>} */
    const ofObjects = new Map();
    /** @type {Map<string, string>} */
    const ofClass   = new Map();

    for (const name of ivars.keys()) {
      ofObjects.set(name, `Cannot use instance variable \`${name}\` in the `
        + 'class\'s static code.');
    }

    for (const name of helpers) {
      ofObjects.set(name, `Cannot use helper function \`${name}\` in the `
        + 'class\'s static code.');
    }

    for (const name of cvars) {
      ofClass.set(name, `Cannot use class variable \`${name}\` outside the `
        + 'class\'s static code.');
    }

    for (const name of staticFuncs) {
      ofClass.set(name, `Cannot use static helper function \`${name}\` `
        + 'outside the class\'s static code.');
    }

    /**
     * @type {Array<[ReadonlyMap<string, string>, *,
     *   ?ReadonlyArray<string|number>]>}
     */
    const parts = [];

    for (const [i, v] of node.vars.entries()) {
      if (v.expr !== undefined) {
        parts.push([ofClass, v.expr, AstWalk.step(path, 'vars', i, 'expr')]);
      }
    }

    if (node.construct !== null) {
      parts.push([ofClass, node.construct, AstWalk.step(path, 'construct')]);
    }

    for (const [field, list] of
      /** @type {Array<[string, ReadonlyArray<FlanFunction>]>} */ (
        [['methods', node.methods], ['funcs', node.funcs]])) {
      for (const [i, f] of list.entries()) {
        parts.push([ofClass, f, AstWalk.step(path, field, i)]);
      }
    }

    for (const [i, v] of node.classVars.entries()) {
      parts.push([ofObjects, v.expr, AstWalk.step(path, 'classVars', i,
        'expr')]);
    }

    for (const [field, list] of
      /** @type {Array<[string, ReadonlyArray<FlanFunction>]>} */ (
        [['staticMethods', node.staticMethods],
          ['staticFuncs', node.staticFuncs]])) {
      for (const [i, f] of list.entries()) {
        parts.push([ofObjects, f, AstWalk.step(path, field, i)]);
      }
    }

    // A class-side reference names a class variable, a static helper
    // function, or a static method, in an object's code.
    const sideProblemOf = (/** @type {string} */ name,
        /** @type {string} */ member, /** @type {boolean} */ isStatic) => {
      if (isStatic) {
        return `Cannot use \`${name}\` in the class's static code.`;
      } else if (!cvars.has(member) && !staticFuncs.has(member)
          && !staticMeths.has(member)) {
        return `Cannot use \`${name}\`: class \`${node.name}\` has no class `
          + 'variable, static helper function, or static method '
          + `\`${member}\`.`;
      }

      return null;
    };

    for (const [others, part, at] of parts) {
      const isStatic = (others === ofObjects);
      const found    = ClassChecks.#walk(part, at, new Set(),
        part.span ?? node.span,
        (n, nAt, sh, where) => {
          const shadow = /** @type {Set<string>} */ (sh);

          if ((n.kind !== 'varRef') && (n.kind !== 'varSet')) {
            return null;
          } else if (shadow.has(n.name)) {
            return null;
          } else if ((n.kind === 'varSet') && cvars.has(n.name)) {
            return problem(`Cannot assign to class variable \`${n.name}\`.`,
              n.span ?? where, nAt);
          } else if ((n.kind === 'varRef') && others.has(n.name)) {
            return problem(/** @type {string} */ (others.get(n.name)),
              n.span ?? where, nAt);
          }

          const member = Class.sideMemberElseNull(n.name);

          if ((member === null) || shadow.has(Class.THIS_NAME)) {
            // No class-side reference, or one of a class inside this one
            // (around whose code `this` is declared), which is that
            // class's to check.
            return null;
          } else if (n.kind === 'varSet') {
            return problem(`Cannot assign to \`${n.name}\`.`,
              n.span ?? where, nAt);
          }

          const message = sideProblemOf(n.name, member, isStatic);

          return (message === null)
            ? null
            : problem(message, n.span ?? where, nAt);
        });

      if (found !== null) {
        return found;
      }
    }

    return null;
  }

  /**
   * Checks a class's constructor (or its lack of one): what it assigns, and
   * what it uses before.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {ReadonlyMap<string, import('#x/Class').ClassVar>} ivars The
   *   instance variables, by name.
   * @param {Readonly<Set<string>>} helpers The helper functions' names.
   * @returns {?ClassProblem} The first rule it breaks, or `null` if none.
   */
  static #checkConstructor(node, path, ivars, helpers) {
    const uninitialized = [...ivars.values()]
      .filter((v) => (v.expr === undefined)).map((v) => v.name);
    const ctor          = node.construct;

    if (ctor === null) {
      if (uninitialized.length === 0) {
        return null;
      }

      return {
        message: `Instance variable \`${uninitialized[0]}\` has no `
          + 'initializer, and no constructor assigns it.',
        span: node.span,
        path
      };
    }

    const ctorPath = AstWalk.step(path, 'construct');
    /** @type {AssignState} */
    const state    = { assigned: new Set(), maybe: new Set(), done: false };
    const locals   = new Set();

    for (const [i, p] of ctor.params.entries()) {
      const v  = ivars.get(p.name);
      const at = AstWalk.step(ctorPath, 'params', i);

      if (v === undefined) {
        locals.add(p.name);
        continue;
      } else if (v.expr !== undefined) {
        return {
          message: `Cannot name constructor parameter \`${p.name}\` like `
            + 'an instance variable with an initializer.',
          span: ctor.span,
          path: at
        };
      } else if (((p.kind === 'opt') || (p.kind === 'optKeyword'))
          && !v.opt) {
        return {
          message: `Cannot bind instance variable \`${p.name}\` to an `
            + `optional parameter: declare it \`const ?${p.name}\`.`,
          span: ctor.span,
          path: at
        };
      }

      state.assigned.add(p.name);
      state.maybe.add(p.name);
    }

    const context = {
      ivars, helpers, all: uninitialized, shadow: /** @type {Set<string>} */ (
        locals)
    };
    const found   = ClassChecks.#analyze(ctor.expr,
      AstWalk.step(ctorPath, 'expr'), state, context, ctor.span);

    if (found !== null) {
      return found;
    } else if (!state.done) {
      for (const name of uninitialized) {
        if (!state.assigned.has(name)) {
          return {
            message: `Instance variable \`${name}\` is not assigned on every `
              + 'path through the constructor.',
            span: ctor.span,
            path: ctorPath
          };
        }
      }
    }

    return null;
  }

  /**
   * Analyzes part of a constructor's body, in order, for what it assigns and
   * uses: a block, statement by statement (an `if` among them branch by
   * branch, and a block which is its result as more of it); and anything
   * else as one statement.
   *
   * @param {FlanNode} node The part.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} span The nearest span around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #analyze(node, path, state, context, span) {
    const here = node.span ?? span;

    if (state.done) {
      // No path reaches here: nothing here is used.
      return null;
    }

    switch (node.kind) {
      case 'block': {
        if (node.breaker !== null) {
          // A named block (or the like), which a `break` may leave early:
          // assigning in it is assigning out of order.
          return ClassChecks.#uses(node, path, state, context, here, true);
        }

        const declared = [...node.vars.map((v) => v.name),
          ...node.funcs.map((f) => /** @type {string} */ (f.name))];

        for (const [i, name] of declared.entries()) {
          if (context.ivars.has(name)) {
            return {
              message: `Cannot declare \`${name}\` in the constructor: it is `
                + 'an instance variable\'s name.',
              span: here,
              path: AstWalk.step(path,
                (i < node.vars.length) ? 'vars' : 'funcs',
                (i < node.vars.length) ? i : (i - node.vars.length))
            };
          }
        }

        const inner = { ...context, shadow: new Set([...context.shadow,
          ...declared]) };

        for (const [i, v] of node.vars.entries()) {
          const found = ClassChecks.#uses(v.expr,
            AstWalk.step(path, 'vars', i, 'expr'), state, inner, here, true);

          if (found !== null) {
            return found;
          }
        }

        for (const [i, f] of node.funcs.entries()) {
          const found = ClassChecks.#uses(f, AstWalk.step(path, 'funcs', i),
            state, inner, here, true);

          if (found !== null) {
            return found;
          }
        }

        for (const [i, s] of node.statements.entries()) {
          const found = ClassChecks.#statement(s,
            AstWalk.step(path, 'statements', i), state, inner, here);

          if (found !== null) {
            return found;
          }
        }

        if (node.result === null) {
          return null;
        } else if (node.result.kind === 'block') {
          // A block as the result, as a declaration after a statement
          // begins (the rest of the body, in a scope of its own), is more of
          // the body, in order.
          return ClassChecks.#analyze(node.result,
            AstWalk.step(path, 'result'), state, inner, here);
        }

        return ClassChecks.#uses(node.result, AstWalk.step(path, 'result'),
          state, inner, here, true);
      }

      default: {
        return ClassChecks.#statement(node, path, state, context, here);
      }
    }
  }

  /**
   * Analyzes one statement of a constructor's body.
   *
   * @param {FlanNode} node The statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} span The nearest span around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #statement(node, path, state, context, span) {
    const here = node.span ?? span;

    if (state.done) {
      return null;
    }

    switch (node.kind) {
      case 'varSet': {
        const name = node.name;

        if (!context.ivars.has(name) || context.shadow.has(name)) {
          return ClassChecks.#uses(node, path, state, context, here, true);
        }

        const found = ClassChecks.#uses(node.expr, AstWalk.step(path, 'expr'),
          state, context, here, true);

        if (found !== null) {
          return found;
        } else if (context.ivars.get(name).expr !== undefined) {
          return {
            message: `Cannot assign instance variable \`${name}\`, which has `
              + 'an initializer.',
            span: here,
            path
          };
        } else if (state.maybe.has(name)) {
          return {
            message: `Cannot assign instance variable \`${name}\` twice.`,
            span: here,
            path
          };
        }

        state.assigned.add(name);
        state.maybe.add(name);
        return null;
      }

      case 'if': {
        const found = ClassChecks.#uses(node.test, AstWalk.step(path, 'test'),
          state, context, here, true);

        if (found !== null) {
          return found;
        }

        const thenState = ClassChecks.#copy(state);
        const elseState = ClassChecks.#copy(state);

        const branchFound =
          ClassChecks.#analyze(node.then, AstWalk.step(path, 'then'), thenState,
            context, here)
          ?? ((node.else === null)
            ? null
            : ClassChecks.#analyze(node.else, AstWalk.step(path, 'else'),
              elseState, context, here));

        if (branchFound !== null) {
          return branchFound;
        }

        if (thenState.done && elseState.done) {
          state.done = true;
        } else if (thenState.done) {
          state.assigned = elseState.assigned;
        } else if (elseState.done) {
          state.assigned = thenState.assigned;
        } else {
          state.assigned = new Set([...thenState.assigned]
            .filter((n) => elseState.assigned.has(n)));
        }

        state.maybe = new Set([...thenState.maybe, ...elseState.maybe]);
        return null;
      }

      case 'block': {
        return ClassChecks.#analyze(node, path, state, context, here);
      }

      case 'throw': {
        const found = ClassChecks.#uses(node, path, state, context, here, true);

        if (found === null) {
          state.done = true;
        }

        return found;
      }

      default: {
        return ClassChecks.#uses(node, path, state, context, here, true);
      }
    }
  }

  /**
   * Checks what part of a constructor uses, given what is assigned before
   * it: that it reads no instance variable not yet assigned, uses `this` or
   * a helper function only once all are, and (if it may not assign) assigns
   * none.
   *
   * @param {FlanNode} node The part.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} span The nearest span around.
   * @param {boolean} noAssigning Whether an assignment of an instance
   *   variable in it is a problem.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #uses(node, path, state, context, span, noAssigning) {
    const { ivars, helpers, all } = context;
    const allAssigned = all.every((n) => state.assigned.has(n));

    return ClassChecks.#walk(node, path, new Set(context.shadow), span,
      (n, at, s, where) => {
        const shadow = /** @type {Set<string>} */ (s);

        if ((n.kind === 'varSet') && noAssigning && ivars.has(n.name)
            && !shadow.has(n.name)) {
          return {
            message: `Cannot assign instance variable \`${n.name}\` here: `
              + 'a constructor assigns one only in a statement of its body, '
              + 'or of a block of an `if` there.',
            span: n.span ?? where,
            path: at
          };
        } else if ((n.kind !== 'varRef') || shadow.has(n.name)) {
          return null;
        }

        const name = n.name;

        if ((name === Class.THIS_NAME) && !allAssigned) {
          return {
            message: 'Cannot use `this` before every instance variable is '
              + 'assigned.',
            span: n.span ?? where,
            path: at
          };
        } else if (helpers.has(name) && !allAssigned) {
          return {
            message: `Cannot use helper function \`${name}\` before every `
              + 'instance variable is assigned.',
            span: n.span ?? where,
            path: at
          };
        } else if (ivars.has(name) && !state.assigned.has(name)
            && (ivars.get(name).expr === undefined)) {
          return {
            message: `Cannot use instance variable \`${name}\` before it is `
              + 'assigned.',
            span: n.span ?? where,
            path: at
          };
        }

        return null;
      });
  }

  /**
   * Finds an assignment of an instance variable in a node, where nothing
   * hides the variable's name.
   *
   * @param {FlanNode} node The node.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {ReadonlyMap<string, *>} ivars The instance variables, by name.
   * @param {string} template The message, `%` standing for the name.
   * @returns {?ClassProblem} The first found, or `null` if none.
   */
  static #assignmentIn(node, path, ivars, template) {
    return ClassChecks.#walk(node, path, new Set(), node.span ?? null,
      (n, at, s, where) =>
        ((n.kind === 'varSet') && ivars.has(n.name)
          && !(/** @type {Set<string>} */ (s)).has(n.name))
          ? {
            message: template.replace('%', n.name),
            span:    n.span ?? where,
            path:    at
          }
          : null);
  }

  /**
   * Copies an assignment state.
   *
   * @param {AssignState} state The state.
   * @returns {AssignState} A copy.
   */
  static #copy(state) {
    return {
      assigned: new Set(state.assigned),
      maybe:    new Set(state.maybe),
      done:     state.done
    };
  }

  /**
   * Walks a tree (see {@link AstWalk}).
   *
   * @param {FlanNode} node The node.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {?Set<string>} shadow The names declared around it, or `null`
   *   when they are not kept (outside a class's checks).
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {(node: *, path: ?ReadonlyArray<string|number>,
   *   shadow: ?Set<string>, span: ?FlanSpan) => ?ClassProblem} visit The
   *   visitor.
   * @returns {?ClassProblem} What the visitor found first, or `null`.
   */
  static #walk(node, path, shadow, outerSpan, visit) {
    return AstWalk.firstOf(node, path, shadow, outerSpan, visit);
  }

  /**
   * Gets the message for a method whose name says what kind of method it
   * is, a getter's (`get <name>`) or an operator's (`op <operator>`), if it
   * breaks that kind's rules: a getter takes no parameters; an operator's
   * method is one a class may define for its objects (not a class's own),
   * with as many positional parameters as its operator passes, where that
   * is a fixed number (`op +` and `op -`, both prefix and binary, one or
   * none).
   *
   * A static method (one of the class's own) follows the same rules, but
   * for the class's own operators' methods: `op as from` is one a class may
   * define, and the others are among the methods every class has (which the
   * caller checks).
   *
   * @param {FlanFunction} method The method.
   * @param {string} shown Its name, as a message writes it.
   * @param {boolean} isStatic Whether it is a static method.
   * @returns {?string} The message, or `null` if it breaks no such rule.
   */
  static #methodKindProblemOf(method, shown, isStatic) {
    const name   = /** @type {string} */ (method.name);
    const params = method.params;
    const what   = isStatic ? 'static method' : 'method';

    if (name.startsWith(ClassChecks.#GETTER_PREFIX)) {
      return (params.length === 0)
        ? null
        : `Cannot define getter \`${shown}\` with parameters: a getter call `
          + 'passes none.';
    } else if (!name.startsWith(ClassChecks.#OPERATOR_PREFIX)) {
      return null;
    } else if (!isStatic && ClassChecks.#CLASS_SIDE_OPERATORS.has(name)) {
      return `Cannot define method \`${shown}\`: it is a class's own `
        + 'method, not an object\'s.';
    } else if (!ClassChecks.#OBJECT_OPERATORS.has(name)
        && !(isStatic && ClassChecks.#CLASS_OPERATORS.has(name))) {
      return isStatic
        ? `Cannot define static method \`${shown}\`: no operator a class may `
          + 'define for itself calls it.'
        : `Cannot define method \`${shown}\`: no operator a class may `
          + 'define for its objects calls it.';
    }

    const arity = ClassChecks.#OBJECT_OPERATORS.get(name)
      ?? ClassChecks.#CLASS_OPERATORS.get(name)
      ?? null;

    if (arity === null) {
      return null;
    }

    const { min, max } = /** @type {{ min: number, max: number }} */ (arity);
    const positional   = params.every((p) =>
      (p.kind === 'required') || (p.kind === 'opt'));

    if (positional && (params.length >= min) && (params.length <= max)) {
      return null;
    }

    const count  = (/** @type {number} */ n) => (n === 0)
      ? 'none'
      : `${n} argument${(n === 1) ? '' : 's'}`;
    const passes = (min === max)
      ? count(min)
      : `${count(min)} or ${count(max)}`;
    const how    = (max === 0) ? '' : ', positionally';

    return `Cannot define ${what} \`${shown}\` with these parameters: its `
      + `operator passes ${passes}${how}.`;
  }

  /**
   * Gets the names of the methods every object has, which no class's
   * methods may take: those of a user-defined class's objects as such.
   *
   * @returns {Readonly<Set<string>>} The names.
   */
  static #universalNames() {
    if (ClassChecks.#universal === null) {
      ClassChecks.#universal =
        ClassChecks.#memberNamesOf(FabricUserObject.prototype);
    }

    return ClassChecks.#universal;
  }

  /**
   * Gets the names of the methods every class has, which no class's static
   * methods may take: those of a user-defined class as such.
   *
   * @returns {Readonly<Set<string>>} The names.
   */
  static #universalClassNames() {
    if (ClassChecks.#universalForClasses === null) {
      ClassChecks.#universalForClasses =
        ClassChecks.#memberNamesOf(FabricUserClass.prototype);
    }

    return ClassChecks.#universalForClasses;
  }

  /**
   * Gets the names of the model protocol's methods of the values with a
   * given JS prototype.
   *
   * @param {object} prototype The prototype.
   * @returns {Readonly<Set<string>>} The names.
   */
  static #memberNamesOf(prototype) {
    const names = new Set();
    /** @type {?object} */
    let   proto = prototype;

    while (proto !== null) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (key.startsWith(ClassChecks.#MEMBER_PREFIX)) {
          // Both the member's own name (`get class`, which a method named by
          // the string `"get class"` would be) and, for a getter, its name
          // without `get ` (`class`, which `p.class` reads).
          const name = key.slice(ClassChecks.#MEMBER_PREFIX.length);

          names.add(name);

          if (name.startsWith(ClassChecks.#GETTER_PREFIX)) {
            names.add(name.slice(ClassChecks.#GETTER_PREFIX.length));
          }
        }
      }

      proto = Object.getPrototypeOf(proto);
    }

    return names;
  }

  static {
    Object.freeze(this);
  }
}
