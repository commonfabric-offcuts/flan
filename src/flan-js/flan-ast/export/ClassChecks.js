import { FabricUserObject } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { Class } from '#x/Class';
import { FreeVariables } from '#x/FreeVariables';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * @typedef {{ message: string, span: ?FlanSpan,
 *   path: ReadonlyArray<string|number> }} ClassProblem
 * A rule of a class statement a tree breaks: the message, the span of where
 * (the nearest one), and the path from the tree's root to there.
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

    return ClassChecks.#walk(root, [], new Set(), null,
      (node, path) => (node.kind === 'class')
        ? ClassChecks.#checkClass(/** @type {Class} */ (node), path)
        : null);
  }

  /**
   * Checks one class statement.
   *
   * @param {Class} node The class statement.
   * @param {ReadonlyArray<string|number>} path Its path.
   * @returns {?ClassProblem} The first rule it breaks, or `null` if none.
   */
  static #checkClass(node, path) {
    const span    = node.span;
    const ivars   = new Map(node.vars.map((v) => [v.name, v]));
    const helpers = new Set(node.funcs.map((f) => /** @type {string} */ (
      f.name)));
    const problem = (/** @type {string} */ message,
        /** @type {?FlanSpan} */ where,
        /** @type {ReadonlyArray<string|number>} */ at) =>
      ({ message, span: where ?? span, path: at });

    // The methods' and helper functions' names.
    const methodNames = new Set();

    for (const [i, m] of node.methods.entries()) {
      const name  = /** @type {string} */ (m.name);
      const shown = IdentifierUtil.nameTextOf(name);
      const at    = [...path, 'methods', i];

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

      const kindProblem = ClassChecks.#methodKindProblemOf(m, shown);

      if (kindProblem !== null) {
        return problem(kindProblem, m.span, at);
      }

      methodNames.add(name);
    }

    for (const [i, f] of node.funcs.entries()) {
      const name = /** @type {string} */ (f.name);

      if (ivars.has(name)) {
        return problem(`Cannot name helper function \`${name}\` like an `
          + 'instance variable.', f.span, [...path, 'funcs', i]);
      }
    }

    // The initializers.
    const initialized = new Set();

    for (const [i, v] of node.vars.entries()) {
      if (v.expr !== undefined) {
        for (const ref of FreeVariables.occurrencesOf(v.expr)) {
          const name = ref.name;
          const at   = [...path, 'vars', i, 'expr'];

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
        const found = ClassChecks.#assignmentIn(f, [...path, field, i],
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
   * Checks a class's constructor (or its lack of one): what it assigns, and
   * what it uses before.
   *
   * @param {Class} node The class statement.
   * @param {ReadonlyArray<string|number>} path Its path.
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

    const ctorPath = [...path, 'construct'];
    /** @type {AssignState} */
    const state    = { assigned: new Set(), maybe: new Set(), done: false };
    const locals   = new Set();

    for (const [i, p] of ctor.params.entries()) {
      const v  = ivars.get(p.name);
      const at = [...ctorPath, 'params', i];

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
    const found   = ClassChecks.#analyze(ctor.expr, [...ctorPath, 'expr'],
      state, context, ctor.span);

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
   * @param {ReadonlyArray<string|number>} path Its path.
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
              path: [...path, (i < node.vars.length) ? 'vars' : 'funcs',
                (i < node.vars.length) ? i : (i - node.vars.length)]
            };
          }
        }

        const inner = { ...context, shadow: new Set([...context.shadow,
          ...declared]) };

        for (const [i, v] of node.vars.entries()) {
          const found = ClassChecks.#uses(v.expr, [...path, 'vars', i, 'expr'],
            state, inner, here, true);

          if (found !== null) {
            return found;
          }
        }

        for (const [i, f] of node.funcs.entries()) {
          const found = ClassChecks.#uses(f, [...path, 'funcs', i], state,
            inner, here, true);

          if (found !== null) {
            return found;
          }
        }

        for (const [i, s] of node.statements.entries()) {
          const found = ClassChecks.#statement(s, [...path, 'statements', i],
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
          return ClassChecks.#analyze(node.result, [...path, 'result'], state,
            inner, here);
        }

        return ClassChecks.#uses(node.result, [...path, 'result'], state,
          inner, here, true);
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
   * @param {ReadonlyArray<string|number>} path Its path.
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

        const found = ClassChecks.#uses(node.expr, [...path, 'expr'], state,
          context, here, true);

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
        const found = ClassChecks.#uses(node.test, [...path, 'test'], state,
          context, here, true);

        if (found !== null) {
          return found;
        }

        const thenState = ClassChecks.#copy(state);
        const elseState = ClassChecks.#copy(state);

        const branchFound =
          ClassChecks.#analyze(node.then, [...path, 'then'], thenState,
            context, here)
          ?? ((node.else === null)
            ? null
            : ClassChecks.#analyze(node.else, [...path, 'else'], elseState,
              context, here));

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
   * @param {ReadonlyArray<string|number>} path Its path.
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
      (n, at, shadow, where) => {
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
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {ReadonlyMap<string, *>} ivars The instance variables, by name.
   * @param {string} template The message, `%` standing for the name.
   * @returns {?ClassProblem} The first found, or `null` if none.
   */
  static #assignmentIn(node, path, ivars, template) {
    return ClassChecks.#walk(node, path, new Set(), node.span ?? null,
      (n, at, shadow, where) =>
        ((n.kind === 'varSet') && ivars.has(n.name) && !shadow.has(n.name))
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
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {Set<string>} shadow The names declared around it.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {(node: *, path: ReadonlyArray<string|number>,
   *   shadow: Set<string>, span: ?FlanSpan) => ?ClassProblem} visit The
   *   visitor.
   * @returns {?ClassProblem} What the visitor found first, or `null`.
   */
  static #walk(node, path, shadow, outerSpan, visit) {
    const span  = node.span ?? outerSpan;
    const found = visit(node, path, shadow, span);

    if (found !== null) {
      return found;
    }

    const walk = (/** @type {*} */ n, /** @type {Array<string|number>} */ at,
        /** @type {Set<string>} */ s = shadow) =>
      ClassChecks.#walk(n, [...path, ...at], s, span, visit);
    const walkAll = (/** @type {ReadonlyArray<*>} */ list, /** @type {string} */
        field, /** @type {Set<string>} */ s = shadow) => {
      for (let i = 0; i < list.length; i++) {
        const got = walk(list[i], [field, i], s);

        if (got !== null) {
          return got;
        }
      }

      return null;
    };
    const plus = (/** @type {Iterable<string>} */ names) =>
      new Set([...shadow, ...names]);

    switch (node.kind) {
      case 'apply': {
        return walk(node.target, ['target']) ?? walk(node.args, ['args'])
          ?? ((node.keywords === null) ? null : walk(node.keywords, ['keywords']));
      }

      case 'block': {
        const inner = plus([...node.vars.map((/** @type {*} */ v) => v.name),
          ...node.funcs.map((/** @type {*} */ f) => f.name)]);

        for (let i = 0; i < node.vars.length; i++) {
          const got = walk(node.vars[i].expr, ['vars', i, 'expr'], inner);

          if (got !== null) {
            return got;
          }
        }

        return walkAll(node.funcs, 'funcs', inner)
          ?? walkAll(node.statements, 'statements', inner)
          ?? ((node.result === null)
            ? null
            : walk(node.result, ['result'], inner));
      }

      case 'call': {
        const got = walk(node.target, ['target'])
          ?? (node.argsAreLiterals ? null : walkAll(node.args, 'args'));

        if (got !== null) {
          return got;
        }

        const { keywords } = node;

        if (keywords !== null) {
          for (let i = 1; i < keywords.length; i += 2) {
            const kwGot = walk(keywords[i], ['keywords', i]);

            if (kwGot !== null) {
              return kwGot;
            }
          }
        }

        return null;
      }

      case 'class': {
        const inner = plus([Class.THIS_NAME,
          ...node.vars.map((/** @type {*} */ v) => v.name),
          ...node.funcs.map((/** @type {*} */ f) => f.name)]);

        for (let i = 0; i < node.vars.length; i++) {
          const { expr } = node.vars[i];

          if (expr !== undefined) {
            const got = walk(expr, ['vars', i, 'expr'], inner);

            if (got !== null) {
              return got;
            }
          }
        }

        return ((node.construct === null)
          ? null
          : walk(node.construct, ['construct'], inner))
          ?? walkAll(node.methods, 'methods', inner)
          ?? walkAll(node.funcs, 'funcs', inner);
      }

      case 'function': {
        const names = node.params.map((/** @type {*} */ p) => p.name);

        if (node.name !== null) {
          names.push(node.name);
        }

        return walk(node.expr, ['expr'], plus(names));
      }

      case 'if': {
        return walk(node.test, ['test']) ?? walk(node.then, ['then'])
          ?? ((node.else === null) ? null : walk(node.else, ['else']));
      }

      case 'isVoid':
      case 'loop':
      case 'varDef':
      case 'varSet': {
        return walk(node.expr, ['expr']);
      }

      case 'program': {
        return walk(node.body, ['body'], plus(node.importedNames));
      }

      case 'throw': {
        return walk(node.problem, ['problem'])
          ?? ((node.keywords === null) ? null : walk(node.keywords, ['keywords']));
      }

      case 'try': {
        return walk(node.body, ['body'])
          ?? ((node.handler === null)
            ? null
            : walk(node.handler, ['handler'],
              (node.catchName === null) ? shadow : plus([node.catchName])))
          ?? ((node.finally === null) ? null : walk(node.finally, ['finally']));
      }

      case 'voidWrangler': {
        return walkAll(node.operands, 'operands');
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
   * Gets the message for a method whose name says what kind of method it
   * is, a getter's (`get <name>`) or an operator's (`op <operator>`), if it
   * breaks that kind's rules: a getter takes no parameters; an operator's
   * method is one a class may define for its objects (not a class's own),
   * with as many positional parameters as its operator passes, where that
   * is a fixed number (`op +` and `op -`, both prefix and binary, one or
   * none).
   *
   * @param {FlanFunction} method The method.
   * @param {string} shown Its name, as a message writes it.
   * @returns {?string} The message, or `null` if it breaks no such rule.
   */
  static #methodKindProblemOf(method, shown) {
    const name   = /** @type {string} */ (method.name);
    const params = method.params;

    if (name.startsWith(ClassChecks.#GETTER_PREFIX)) {
      return (params.length === 0)
        ? null
        : `Cannot define getter \`${shown}\` with parameters: a getter call `
          + 'passes none.';
    } else if (!name.startsWith(ClassChecks.#OPERATOR_PREFIX)) {
      return null;
    } else if (ClassChecks.#CLASS_SIDE_OPERATORS.has(name)) {
      return `Cannot define method \`${shown}\`: it is a class's own `
        + 'method, not an object\'s.';
    } else if (!ClassChecks.#OBJECT_OPERATORS.has(name)) {
      return `Cannot define method \`${shown}\`: no operator a class may `
        + 'define for its objects calls it.';
    }

    const arity = ClassChecks.#OBJECT_OPERATORS.get(name);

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

    return `Cannot define method \`${shown}\` with these parameters: its `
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
      const names = new Set();
      let   proto = FabricUserObject.prototype;

      while (proto !== null) {
        for (const key of Object.getOwnPropertyNames(proto)) {
          if (key.startsWith(ClassChecks.#MEMBER_PREFIX)) {
            // Both the member's own name (`get class`, which a method named
            // by the string `"get class"` would be) and, for a getter, its
            // name without `get ` (`class`, which `p.class` reads).
            const name = key.slice(ClassChecks.#MEMBER_PREFIX.length);

            names.add(name);

            if (name.startsWith(ClassChecks.#GETTER_PREFIX)) {
              names.add(name.slice(ClassChecks.#GETTER_PREFIX.length));
            }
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
