import { FlanArgError, FlanInternalError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Call } from '#x/Call';
import { Class } from '#x/Class';
import { Function } from '#x/Function';
import { TopLevelBlocks } from '#x/TopLevelBlocks';
import { UniversalPrelude } from '#x/UniversalPrelude';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/Block').Block} Block */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * @typedef {{
 *   kind:  'unused'|'markedUsed',
 *   what:  string,
 *   name:  string,
 *   path:  ReadonlyArray<string|number>,
 *   span:  ?FlanSpan
 * }} UnusedBinding
 * A binding which breaks the rule: one never used and not marked `unused`
 * (`unused`), or one marked `unused` which is used (`markedUsed`); `what`,
 * the kind of binding, as an error names it (`variable`, `argument`,
 * `function`, `class`, `import`, `instance variable`, `static variable`,
 * `member class`, `static member class`, `helper function`, or `static
 * helper function`); `name`, its name; `path`, the steps from the root to
 * its node (fields and array indexes, as an AST error's path is written);
 * and `span`, the span of its node, or of the nearest node around it with
 * one, or `null`.
 */

/**
 * @typedef {null|{ before: WalkPath, step: string|number }} WalkPath
 * The steps from the root to a node, as the walk keeps them: the last step,
 * after the path to the node it is a step from (`null` for the root's, which
 * has no steps), so that a path is extended at the same small cost however
 * long it is, and made an array only for a finding.
 */

/**
 * @typedef {{
 *   name:   string,
 *   what:   string,
 *   marked: boolean,
 *   used:   boolean,
 *   path:   WalkPath,
 *   span:   ?FlanSpan
 * }} Binding
 * A binding as the walk tracks it: what {@link UnusedBinding} has (its path
 * as the walk keeps it), whether it is marked `unused`, and whether anything
 * reads it.
 */

/**
 * The analysis of bindings which are never used, as the manual's page on
 * declarations describes it (its section "Unused bindings"): every name a
 * program binds must be read somewhere in its scope, unless its definition
 * is marked `unused`, and a definition so marked must not be. An assignment
 * is no read. The bindings which count are the `const` and `let` declarations,
 * the function and class statements, the declared arguments, the catch names,
 * the imports (a namespace import counts as read through any reference to it,
 * `ns.name`), and a class's private members: its instance and static
 * variables, its member classes, and its helper functions (read by name in
 * its code, or a static one as `class.x` or `C.x`). The rest is no binding
 * of a program's own and does not count: a placeholder argument (`-`),
 * which binds no name; a method, which a message reaches; a function
 * expression's or a class's own name inside its own code, so that a function
 * which only calls itself is unused; a top-level program's arguments, which
 * its run binds; and the universal prelude's `intrinsics`. A module's
 * exported definitions, and a program's top-level function `main` (which its
 * vat calls), are read by definition. A binding the parser makes up in a
 * desugaring (a constructor's renamed argument, say) counts as any other
 * does, and is read by the code made with it.
 */
export class UnusedBindings {
  /**
   * @type {Array<Map<string, ?Binding>>} The scopes, outermost first: each
   * name bound, to its binding, or to `null` for a binding which does not
   * count.
   */
  #scopes = [];

  /**
   * @type {Array<{ ownName: string, statics: Map<string, Binding> }>} The
   * classes whose code the walk is in, outermost first: each class's own
   * name, and its static variables' and static helper functions' bindings,
   * which a class-side reference (`StaticRef`) reads.
   */
  #classes = [];

  /** @type {Array<Binding>} Every binding which counts, in walk order. */
  #bindings = [];

  /**
   * @type {Set<*>} The definitions which are read by definition: a module's
   * exported ones, a program's top-level `main`, and (for a REPL entry) any
   * top-level definition not marked `unused`.
   */
  #readAnyway = new Set();

  /**
   * @type {?Readonly<Set<Block>>} Synthesized top-level blocks whose unmarked
   * definitions count as read by definition (for a REPL entry whose bindings
   * persist to later entries), or `null` for none.
   */
  #allowUnusedTopBlocks = null;

  /**
   * @type {boolean} Whether a program's top-level imports count as read by
   * definition (for a REPL entry whose imports persist to later entries).
   */
  #allowUnusedImports = false;

  /**
   * Constructs an instance.
   *
   * @param {?Readonly<Set<Block>>} [allowUnusedTopBlocks] Synthesized
   *   top-level blocks whose unmarked definitions count as read by definition
   *   (`null` by default).
   * @param {boolean} [allowUnusedImports] Whether top-level imports count as
   *   read by definition (`false` by default).
   */
  constructor(allowUnusedTopBlocks = null, allowUnusedImports = false) {
    this.#allowUnusedTopBlocks = allowUnusedTopBlocks;
    this.#allowUnusedImports   = allowUnusedImports;
  }

  //
  // Instance members
  //

  /**
   * Declares a name in the innermost scope.
   *
   * @param {string} name The name.
   * @param {?string} what What it is, as an error names it, or `null` for a
   *   binding which does not count.
   * @param {boolean} marked Whether it is marked `unused`.
   * @param {WalkPath} path Its definition's path.
   * @param {?FlanSpan} span Its definition's span, or the nearest around.
   * @param {*} [definition] Its definition's node, if it has one of its own.
   * @returns {?Binding} The binding, or `null` for one which does not count.
   */
  #declare(name, what, marked, path, span, definition = null) {
    /** @type {?Binding} */
    let binding = null;

    if (what !== null) {
      binding = {
        name, what, marked, path, span,
        used: (definition !== null) && this.#readAnyway.has(definition)
      };
      this.#bindings.push(binding);
    }

    /** @type {Map<string, ?Binding>} */ (this.#scopes.at(-1))
      .set(name, binding);

    return binding;
  }

  /**
   * Finds the binding a name refers to, if it is one which counts.
   *
   * @param {string} name The name.
   * @returns {?Binding} The binding, or `null` if it is none which counts
   *   (or the name is free).
   */
  #lookup(name) {
    for (let i = this.#scopes.length - 1; i >= 0; i--) {
      const scope = this.#scopes[i];

      if (scope.has(name)) {
        return /** @type {?Binding} */ (scope.get(name));
      }
    }

    return null;
  }

  /**
   * Walks a node, in a scope of its own if asked.
   *
   * @param {FlanNode} node The node.
   * @param {WalkPath} path Its path.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   */
  #walk(node, path, outerSpan) {
    const span = node.span ?? outerSpan;
    const walk = (/** @type {*} */ n, /** @type {string|number} */ a,
        /** @type {string|number|undefined} */ b = undefined,
        /** @type {string|number|undefined} */ c = undefined) =>
      this.#walk(n, UnusedBindings.#step(path, a, b, c), span);
    const walkAll = (/** @type {ReadonlyArray<*>} */ list,
        /** @type {string} */ field) => {
      for (const [i, n] of list.entries()) {
        walk(n, field, i);
      }
    };

    switch (node.kind) {
      case 'program': {
        this.#walkProgram(node, path, span);
        break;
      }

      case 'block': {
        this.#scopes.push(new Map());

        if (node.breakerName !== null) {
          this.#declare(node.breakerName, null, false, path, span);
        }

        for (const [i, v] of node.vars.entries()) {
          if (v.guard !== null) {
            walk(v.guard, 'vars', i, 'guard');
          }
          walk(v.expr, 'vars', i, 'expr');
          this.#declare(v.name, 'variable', v.unused,
            UnusedBindings.#step(path, 'vars', i), v.span ?? span, v);
        }

        for (const [i, f] of node.funcs.entries()) {
          this.#declare(/** @type {string} */ (f.name),
            (f.kind === 'class') ? 'class' : 'function', f.unused,
            UnusedBindings.#step(path, 'funcs', i), f.span ?? span, f);
        }

        walkAll(node.funcs, 'funcs');
        walkAll(node.statements, 'statements');

        if (node.result !== null) {
          walk(node.result, 'result');
        }

        this.#scopes.pop();
        break;
      }

      case 'function': {
        this.#walkFunction(node, path, span, true);
        break;
      }

      case 'class': {
        this.#walkClass(node, path, span);
        break;
      }

      case 'try': {
        walk(node.body, 'body');

        if (node.handler !== null) {
          this.#scopes.push(new Map());

          const catchArg = node.catchArg;

          if (catchArg !== null) {
            // A catch name is never a placeholder.
            this.#declare(/** @type {string} */ (catchArg.name), 'variable',
              catchArg.unused, UnusedBindings.#step(path, 'catchArg'),
              catchArg.span ?? span);
          }

          walk(node.handler, 'handler');
          this.#scopes.pop();
        }

        if (node.finally !== null) {
          walk(node.finally, 'finally');
        }
        break;
      }

      case 'varRef': {
        const binding = this.#lookup(node.name);

        if (binding !== null) {
          binding.used = true;
        }
        break;
      }

      case 'varSet': {
        // An assignment is no read of its variable.
        walk(node.expr, 'expr');
        break;
      }

      case 'staticRef': {
        walk(node.target, 'target');
        this.#readStatic(node);
        break;
      }

      case 'call': {
        this.#walkChain(node, path, span);
        break;
      }

      case 'message': {
        walkAll(node.args, 'args');
        this.#walkKeywords(node.keywords, walk);
        break;
      }

      case 'if': {
        walk(node.test, 'test');
        walk(node.then, 'then');

        if (node.else !== null) {
          walk(node.else, 'else');
        }
        break;
      }

      case 'isVoid':
      case 'loop': {
        walk(node.expr, 'expr');
        break;
      }

      case 'varDef': {
        if (node.guard !== null) {
          walk(node.guard, 'guard');
        }
        walk(node.expr, 'expr');
        break;
      }

      case 'throw': {
        walk(node.problem, 'problem');

        if (node.keywords !== null) {
          walk(node.keywords, 'keywords');
        }
        break;
      }

      case 'superConstruct': {
        walk(node.args, 'args');

        if (node.keywords !== null) {
          walk(node.keywords, 'keywords');
        }
        break;
      }

      case 'voidWrangler': {
        walkAll(node.operands, 'operands');
        break;
      }

      case 'arg': {
        if (node.guard !== null) {
          walk(node.guard, 'guard');
        }
        break;
      }

      case 'optionalGuard': {
        walk(node.guard, 'guard');
        break;
      }

      case 'import':
      case 'intrinsics':
      case 'literal':
      case 'super':
      case 'voidGuard': {
        break;
      }

      default: {
        throw FlanInternalError.unexpectedNodeKind(
          /** @type {{ kind: string }} */ (node).kind);
      }
    }
  }

  /**
   * Walks a chain of calls (see `Call.chainOf()`), as {@link #walk} walks a
   * call, but with a loop: the innermost target, then each call's message,
   * from the innermost call out.
   *
   * @param {Call} node The chain's last call.
   * @param {WalkPath} path Its path.
   * @param {?FlanSpan} span Its span, or the nearest around.
   */
  #walkChain(node, path, span) {
    const chain = Call.chainOf(node);
    const last  = chain.length - 1;
    const spans = AstWalk.chainSpansOf(chain, span);
    // Each call's path, from the outermost in.
    const paths = new Array(chain.length);

    paths[last] = path;

    for (let i = last - 1; i >= 0; i--) {
      paths[i] = UnusedBindings.#step(paths[i + 1], 'target');
    }

    this.#walk(chain[0].target, UnusedBindings.#step(paths[0], 'target'),
      spans[0]);

    for (let i = 0; i <= last; i++) {
      this.#walk(chain[i].message, UnusedBindings.#step(paths[i], 'message'),
        spans[i]);
    }
  }

  /**
   * Walks a message's keyword arguments' expressions, the odd elements of
   * its pairs.
   *
   * @param {?ReadonlyArray<*>} keywords The pairs, or `null` for none.
   * @param {(n: *, a: string, b: number) => void} walk Walks a node of the
   *   message, by its field and index.
   */
  #walkKeywords(keywords, walk) {
    if (keywords !== null) {
      for (let i = 1; i < keywords.length; i += 2) {
        walk(keywords[i], 'keywords', i);
      }
    }
  }

  /**
   * Walks a program: its imports bind their names around its body, and so
   * does the universal prelude's `intrinsics`.
   *
   * @param {*} node The program.
   * @param {WalkPath} path Its path.
   * @param {?FlanSpan} span Its span, or the nearest around.
   */
  #walkProgram(node, path, span) {
    const { body } = node;

    if (body.kind === 'block') {
      // A module's exports and the function `main` a program's vat calls are
      // read by definition.
      const exported = new Set(node.exports);

      for (const d of TopLevelBlocks.definitionsOf(body)) {
        if (exported.has(d.name)
            || ((d.kind === 'function') && (d.name === UnusedBindings.#MAIN))) {
          this.#readAnyway.add(d);
        }
      }
    }

    if (this.#allowUnusedTopBlocks !== null) {
      // For a REPL entry, unmarked definitions in its synthesized top-level
      // blocks persist to later entries and are read by definition.
      for (const block of this.#allowUnusedTopBlocks) {
        for (const v of block.vars) {
          if (!v.unused) {
            this.#readAnyway.add(v);
          }
        }

        for (const f of block.funcs) {
          if (!f.unused) {
            this.#readAnyway.add(f);
          }
        }
      }
    }

    this.#scopes.push(new Map());
    this.#declare(UniversalPrelude.INTRINSICS_NAME, null, false, path, span);

    for (const [i, imp] of node.imports.entries()) {
      const at       = UnusedBindings.#step(path, 'imports', i);
      const impSpan  = imp.span ?? span;

      if (imp.namespace !== null) {
        // A namespace import's bindings are its references: it is read if
        // it has any (or in a REPL entry, where later entries may use it).
        const binding = this.#declare(imp.namespace, 'import', false, at,
          impSpan);

        if (binding !== null) {
          binding.used = this.#allowUnusedImports
            || (imp.bindings.length !== 0);
        }
      }

      for (const { name } of imp.bindings) {
        const binding = this.#declare(name,
          (imp.namespace === null) ? 'import' : null, false, at, impSpan);

        if ((binding !== null) && this.#allowUnusedImports) {
          binding.used = true;
        }
      }
    }

    if ((body.kind === 'function')
        && (body.args[0]?.name === Function.EMIT_NAME)) {
      // A top-level program's function, whose arguments its run binds.
      this.#walkFunction(body, UnusedBindings.#step(path, 'body'), span,
        false);
    } else {
      this.#walk(body, UnusedBindings.#step(path, 'body'), span);
    }

    this.#scopes.pop();
  }

  /**
   * Walks a function: its declared arguments, and its own name if it binds
   * one, are bound in its expression.
   *
   * @param {*} node The function.
   * @param {WalkPath} path Its path.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {boolean} argsCount Whether its declared arguments are bindings
   *   which count (not a top-level program's, which its run binds).
   */
  #walkFunction(node, path, outerSpan, argsCount) {
    const span = node.span ?? outerSpan;

    // Each argument's guard and the result guard resolve in the scope around
    // the function, so they read bindings from that scope, not its declared
    // arguments or a function expression's own name.
    for (const [i, a] of node.args.entries()) {
      if (a.guard !== null) {
        this.#walk(a.guard, UnusedBindings.#step(path, 'args', i, 'guard'),
          a.span ?? span);
      }
    }

    if (node.resultGuard !== null) {
      this.#walk(node.resultGuard,
        UnusedBindings.#step(path, 'resultGuard'), span);
    }

    this.#scopes.push(new Map());

    if (node.bindsOwnName) {
      this.#declare(node.ownName, null, false, path, span);
    }

    for (const [i, a] of node.args.entries()) {
      // A placeholder binds no name.
      if (a.name !== null) {
        this.#declare(a.name, argsCount ? 'argument' : null, a.unused,
          UnusedBindings.#step(path, 'args', i), a.span ?? span);
      }
    }

    this.#walk(node.expr, UnusedBindings.#step(path, 'expr'), span);
    this.#scopes.pop();
  }

  /**
   * Walks a class: its superclass expression in the scope around it, and
   * its code in a scope which binds `this`, `class`, `super`, its own name,
   * and its private members.
   *
   * @param {*} node The class.
   * @param {WalkPath} path Its path.
   * @param {?FlanSpan} span Its span, or the nearest around.
   */
  #walkClass(node, path, span) {
    this.#walk(node.superclass, UnusedBindings.#step(path, 'superclass'),
      span);

    this.#scopes.push(new Map());

    for (const name of [Class.THIS_NAME, Class.KEYWORD, Class.SUPER_NAME,
      node.ownName]) {
      this.#declare(name, null, false, path, span);
    }

    /** @type {Map<string, Binding>} */
    const statics = new Map();
    const member  = (/** @type {*} */ m, /** @type {string} */ what,
        /** @type {string} */ field, /** @type {number} */ i,
        isStatic = false) => {
      const binding = this.#declare(m.name, what, m.unused ?? false,
        UnusedBindings.#step(path, field, i), m.span ?? span);

      if (isStatic && (binding !== null)) {
        statics.set(m.name, binding);
      }
    };

    for (const [i, v] of node.instanceVars.entries()) {
      member(v, v.memberClass ? 'member class' : 'instance variable',
        'instanceVars', i);
    }

    for (const [i, f] of node.instanceFuncs.entries()) {
      member(f, 'helper function', 'instanceFuncs', i);
    }

    for (const [i, v] of node.staticVars.entries()) {
      member(v, v.memberClass ? 'static member class' : 'static variable',
        'staticVars', i, true);
    }

    for (const [i, f] of node.staticFuncs.entries()) {
      member(f, 'static helper function', 'staticFuncs', i, true);
    }

    this.#classes.push({ ownName: node.ownName, statics });

    for (const [i, v] of node.instanceVars.entries()) {
      if (v.guard !== null) {
        this.#walk(v.guard,
          UnusedBindings.#step(path, 'instanceVars', i, 'guard'),
          v.span ?? span);
      }
    }

    for (const [i, v] of node.staticVars.entries()) {
      if (v.guard !== null) {
        this.#walk(v.guard,
          UnusedBindings.#step(path, 'staticVars', i, 'guard'),
          v.span ?? span);
      }
    }

    const walkFn = (/** @type {*} */ f, /** @type {string} */ field,
        /** @type {?number} */ i = null) =>
      this.#walkFunction(f,
        (i === null)
          ? UnusedBindings.#step(path, field)
          : UnusedBindings.#step(path, field, i),
        span, true);

    walkFn(node.instanceConstructor, 'instanceConstructor');
    walkFn(node.staticConstructor, 'staticConstructor');

    for (const field of ['instanceMethods', 'instanceFuncs', 'staticMethods',
      'staticFuncs']) {
      for (const [i, f] of node[field].entries()) {
        walkFn(f, field, i);
      }
    }

    this.#classes.pop();
    this.#scopes.pop();
  }

  /**
   * Notes the read a class-side reference makes of a class's static
   * variable or static helper function: of the class `class` refers to (the
   * nearest), or the one its name does.
   *
   * @param {*} node The `StaticRef`.
   */
  #readStatic(node) {
    const { target } = node;

    if (target.kind !== 'varRef') {
      return;
    }

    for (let i = this.#classes.length - 1; i >= 0; i--) {
      const cls = this.#classes[i];

      if ((target.name === Class.KEYWORD) || (target.name === cls.ownName)) {
        const binding = cls.statics.get(node.name);

        if (binding !== undefined) {
          binding.used = true;
        }
        return;
      }
    }
  }

  /**
   * Gets the first binding found which breaks the rule, in the order the
   * walk declared them.
   *
   * @returns {?UnusedBinding} The binding, or `null` if there is none.
   */
  #firstFound() {
    for (const b of this.#bindings) {
      if (b.used === b.marked) {
        return Object.freeze({
          kind: b.marked ? 'markedUsed' : 'unused',
          what: b.what,
          name: b.name,
          path: Object.freeze(UnusedBindings.#stepsOf(b.path)),
          span: b.span
        });
      }
    }

    return null;
  }

  //
  // Static members
  //

  /** @type {string} The name of the function a program's vat calls. */
  static #MAIN = 'main';

  /**
   * Finds the first binding in a tree (a program's, or any node's) which
   * breaks the rule, as the class header describes it.
   *
   * @param {FlanNode} node The root.
   * @param {{ allowUnusedTopBlocks?: ?Readonly<Set<Block>>,
   *   allowUnusedImports?: boolean }} [options] Options for REPL entries whose
   *   top-level definitions or imports persist to later entries.
   * @returns {?UnusedBinding} The first, or `null` if there is none.
   */
  static firstOf(node, options = {}) {
    if (typeof node?.kind !== 'string') {
      throw FlanArgError.mustBe('node', 'a node of a parsed program');
    }

    const {
      allowUnusedTopBlocks = null,
      allowUnusedImports   = false
    } = options;
    const walker = new UnusedBindings(allowUnusedTopBlocks, allowUnusedImports);

    walker.#scopes.push(new Map());
    walker.#walk(node, null, null);

    return walker.#firstFound();
  }

  /**
   * Composes the message for a binding which breaks the rule, without its
   * location, as the manual's errors page catalogs it.
   *
   * @param {UnusedBinding} found The binding.
   * @returns {string} The message.
   */
  static messageOf(found) {
    const { kind, name, what } = found;
    const text = VarRef.referenceTextOf(name);

    if (kind === 'markedUsed') {
      return `Cannot mark \`${text}\` unused: it is used.`;
    } else if (what === 'import') {
      return `Unused import \`${text}\`: use it, or remove it.`;
    }

    return `Unused ${what} \`${text}\`: use it, or mark it \`unused\`.`;
  }

  /**
   * Extends a path by up to three steps.
   *
   * @param {WalkPath} path The path.
   * @param {string|number} a A step.
   * @param {string|number} [b] Another step, if any.
   * @param {string|number} [c] A third step, if any.
   * @returns {WalkPath} The extended path.
   */
  static #step(path, a, b = undefined, c = undefined) {
    let result = { before: path, step: a };

    if (b !== undefined) {
      result = { before: result, step: b };
    }

    if (c !== undefined) {
      result = { before: result, step: c };
    }

    return result;
  }

  /**
   * Gets a path's steps, from the root, as an array.
   *
   * @param {WalkPath} path The path.
   * @returns {Array<string|number>} The steps.
   */
  static #stepsOf(path) {
    const steps = [];

    for (let at = path; at !== null; at = at.before) {
      steps.push(at.step);
    }

    return steps.reverse();
  }

  static {
    Object.freeze(this);
  }
}
