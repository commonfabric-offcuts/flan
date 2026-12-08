import { FabricUserObject } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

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

  /** @type {string} The prefix of the members of the model protocol. */
  static #MEMBER_PREFIX = '_model_';

  /** @type {string} The prefix of a getter's name in the model protocol. */
  static #GETTER_PREFIX = 'get ';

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
      const name = /** @type {string} */ (m.name);
      const at   = ClassChecks.#step(path, 'methods', i);

      if (methodNames.has(name)) {
        return problem(`Cannot define method \`${name}\` twice.`, m.span, at);
      } else if (ivars.has(name)) {
        return problem(
          `Cannot name method \`${name}\` like an instance variable.`,
          m.span, at);
      } else if (ClassChecks.#universalNames().has(name)) {
        return problem(`Cannot define method \`${name}\`: every object has `
          + 'a method of that name.', m.span, at);
      }

      methodNames.add(name);
    }

    for (const [i, f] of node.funcs.entries()) {
      const name = /** @type {string} */ (f.name);

      if (ivars.has(name)) {
        return problem(`Cannot name helper function \`${name}\` like an `
          + 'instance variable.', f.span, ClassChecks.#step(path, 'funcs', i));
      }
    }

    // The initializers.
    const initialized = new Set();

    for (const [i, v] of node.vars.entries()) {
      if (v.expr !== undefined) {
        for (const ref of FreeVariables.occurrencesOf(v.expr)) {
          const name = ref.name;
          const at   = ClassChecks.#step(path, 'vars', i, 'expr');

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
        [['methods', node.methods], ['funcs', node.funcs]])) {
      for (const [i, f] of list.entries()) {
        const found = ClassChecks.#assignmentIn(f,
          ClassChecks.#step(path, field, i), ivars,
          'Cannot assign to instance variable `%` outside the constructor.');

        if (found !== null) {
          return found;
        }
      }
    }

    return ClassChecks.#checkConstructor(node, path, ivars, helpers);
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

    const ctorPath = ClassChecks.#step(path, 'construct');
    /** @type {AssignState} */
    const state    = { assigned: new Set(), maybe: new Set(), done: false };
    const locals   = new Set();

    for (const [i, p] of ctor.params.entries()) {
      const v  = ivars.get(p.name);
      const at = ClassChecks.#step(ctorPath, 'params', i);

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
      ClassChecks.#step(ctorPath, 'expr'), state, context, ctor.span);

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
              path: ClassChecks.#step(path,
                (i < node.vars.length) ? 'vars' : 'funcs',
                (i < node.vars.length) ? i : (i - node.vars.length))
            };
          }
        }

        const inner = { ...context, shadow: new Set([...context.shadow,
          ...declared]) };

        for (const [i, v] of node.vars.entries()) {
          const found = ClassChecks.#uses(v.expr,
            ClassChecks.#step(path, 'vars', i, 'expr'),
            state, inner, here, true);

          if (found !== null) {
            return found;
          }
        }

        for (const [i, f] of node.funcs.entries()) {
          const found = ClassChecks.#uses(f,
            ClassChecks.#step(path, 'funcs', i), state, inner, here, true);

          if (found !== null) {
            return found;
          }
        }

        for (const [i, s] of node.statements.entries()) {
          const found = ClassChecks.#statement(s,
            ClassChecks.#step(path, 'statements', i),
            state, inner, here);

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
            ClassChecks.#step(path, 'result'), state, inner, here);
        }

        return ClassChecks.#uses(node.result,
          ClassChecks.#step(path, 'result'), state, inner, here, true);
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

        const found = ClassChecks.#uses(node.expr,
          ClassChecks.#step(path, 'expr'), state, context, here, true);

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
        const found = ClassChecks.#uses(node.test,
          ClassChecks.#step(path, 'test'), state, context, here, true);

        if (found !== null) {
          return found;
        }

        const thenState = ClassChecks.#copy(state);
        const elseState = ClassChecks.#copy(state);

        const branchFound =
          ClassChecks.#analyze(node.then, ClassChecks.#step(path, 'then'),
            thenState, context, here)
          ?? ((node.else === null)
            ? null
            : ClassChecks.#analyze(node.else,
              ClassChecks.#step(path, 'else'), elseState, context, here));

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
   * Walks a tree depth first in each node's field order, with the names
   * declared around each node (which hide what is outside), calling a
   * visitor on each node until it finds something.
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
    const span  = node.span ?? outerSpan;
    const found = visit(node, path, shadow, span);

    if (found !== null) {
      return found;
    }

    const walk = (/** @type {*} */ n, /** @type {?Set<string>} */ s,
        /** @type {string|number} */ a,
        /** @type {string|number|undefined} */ b = undefined,
        /** @type {string|number|undefined} */ c = undefined) =>
      ClassChecks.#walk(n, ClassChecks.#step(path, a, b, c), s, span, visit);
    const walkAll = (/** @type {ReadonlyArray<*>} */ list,
        /** @type {string} */ field, /** @type {?Set<string>} */ s) => {
      for (let i = 0; i < list.length; i++) {
        const got = walk(list[i], s, field, i);

        if (got !== null) {
          return got;
        }
      }

      return null;
    };

    switch (node.kind) {
      case 'apply': {
        return walk(node.target, shadow, 'target')
          ?? walk(node.args, shadow, 'args')
          ?? ((node.keywords === null)
            ? null
            : walk(node.keywords, shadow, 'keywords'));
      }

      case 'block': {
        const inner = (shadow === null)
          ? null
          : ClassChecks.#plus(shadow,
            [...node.vars.map((/** @type {*} */ v) => v.name),
              ...node.funcs.map((/** @type {*} */ f) => f.name)]);

        for (let i = 0; i < node.vars.length; i++) {
          const got = walk(node.vars[i].expr, inner, 'vars', i, 'expr');

          if (got !== null) {
            return got;
          }
        }

        return walkAll(node.funcs, 'funcs', inner)
          ?? walkAll(node.statements, 'statements', inner)
          ?? ((node.result === null)
            ? null
            : walk(node.result, inner, 'result'));
      }

      case 'call': {
        const got = walk(node.target, shadow, 'target')
          ?? (node.argsAreLiterals ? null : walkAll(node.args, 'args', shadow));

        if (got !== null) {
          return got;
        }

        const { keywords } = node;

        if (keywords !== null) {
          for (let i = 1; i < keywords.length; i += 2) {
            const kwGot = walk(keywords[i], shadow, 'keywords', i);

            if (kwGot !== null) {
              return kwGot;
            }
          }
        }

        return null;
      }

      case 'class': {
        const inner = (shadow === null)
          ? null
          : ClassChecks.#plus(shadow, [Class.THIS_NAME,
            ...node.vars.map((/** @type {*} */ v) => v.name),
            ...node.funcs.map((/** @type {*} */ f) => f.name)]);

        for (let i = 0; i < node.vars.length; i++) {
          const { expr } = node.vars[i];

          if (expr !== undefined) {
            const got = walk(expr, inner, 'vars', i, 'expr');

            if (got !== null) {
              return got;
            }
          }
        }

        return ((node.construct === null)
          ? null
          : walk(node.construct, inner, 'construct'))
          ?? walkAll(node.methods, 'methods', inner)
          ?? walkAll(node.funcs, 'funcs', inner);
      }

      case 'function': {
        let inner = null;

        if (shadow !== null) {
          const names = node.params.map((/** @type {*} */ p) => p.name);

          if (node.name !== null) {
            names.push(node.name);
          }

          inner = ClassChecks.#plus(shadow, names);
        }

        return walk(node.expr, inner, 'expr');
      }

      case 'if': {
        return walk(node.test, shadow, 'test')
          ?? walk(node.then, shadow, 'then')
          ?? ((node.else === null) ? null : walk(node.else, shadow, 'else'));
      }

      case 'isVoid':
      case 'loop':
      case 'varDef':
      case 'varSet': {
        return walk(node.expr, shadow, 'expr');
      }

      case 'program': {
        const inner = (shadow === null)
          ? null
          : ClassChecks.#plus(shadow, node.importedNames);

        return walk(node.body, inner, 'body');
      }

      case 'throw': {
        return walk(node.problem, shadow, 'problem')
          ?? ((node.keywords === null)
            ? null
            : walk(node.keywords, shadow, 'keywords'));
      }

      case 'try': {
        return walk(node.body, shadow, 'body')
          ?? ((node.handler === null)
            ? null
            : walk(node.handler,
              ((shadow === null) || (node.catchName === null))
                ? shadow
                : ClassChecks.#plus(shadow, [node.catchName]),
              'handler'))
          ?? ((node.finally === null)
            ? null
            : walk(node.finally, shadow, 'finally'));
      }

      case 'voidWrangler': {
        return walkAll(node.operands, 'operands', shadow);
      }

      case 'import':
      case 'intrinsics':
      case 'literal':
      case 'varRef': {
        return null;
      }

      default: {
        throw FlanInternalError.unexpectedNodeKind(
          /** @type {{ kind: string }} */ (node).kind);
      }
    }
  }

  /**
   * Gets a set of names in scope with more names added.
   *
   * @param {Set<string>} shadow The names in scope.
   * @param {Iterable<string>} names The names to add.
   * @returns {Set<string>} The new set.
   */
  static #plus(shadow, names) {
    return new Set([...shadow, ...names]);
  }

  /**
   * Extends a path by up to three steps, when saying where; when only
   * finding (`path` is `null`), gives `null` and makes nothing.
   *
   * @param {?ReadonlyArray<string|number>} path The path.
   * @param {string|number} a A step.
   * @param {string|number} [b] Another step, if any.
   * @param {string|number} [c] A third step, if any.
   * @returns {?Array<string|number>} The extended path, or `null`.
   */
  static #step(path, a, b = undefined, c = undefined) {
    if (path === null) {
      return null;
    } else if (b === undefined) {
      return [...path, a];
    } else if (c === undefined) {
      return [...path, a, b];
    }

    return [...path, a, b, c];
  }

  /**
   * Gets the names of the methods every object has, which no class's
   * methods may take: those of a user-defined class's objects as such.
   *
   * @returns {Readonly<Set<string>>} The names.
   */
  static #universalNames() {
    if (ClassChecks.#universal === null) {
      const names = new Set();
      let   proto = FabricUserObject.prototype;

      while (proto !== null) {
        for (const key of Object.getOwnPropertyNames(proto)) {
          if (key.startsWith(ClassChecks.#MEMBER_PREFIX)) {
            // A getter's name is its own, without `get `: `get class` takes
            // `class`.
            const name = key.slice(ClassChecks.#MEMBER_PREFIX.length);

            names.add(name.startsWith(ClassChecks.#GETTER_PREFIX)
              ? name.slice(ClassChecks.#GETTER_PREFIX.length)
              : name);
          }
        }

        proto = Object.getPrototypeOf(proto);
      }

      ClassChecks.#universal = names;
    }

    return ClassChecks.#universal;
  }


  static {
    Object.freeze(this);
  }
}
