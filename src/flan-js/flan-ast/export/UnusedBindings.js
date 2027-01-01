import { FlanArgError, FlanInternalError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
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
 * @typedef {{
 *   name:   string,
 *   what:   string,
 *   marked: boolean,
 *   used:   boolean,
 *   path:   ReadonlyArray<string|number>,
 *   span:   ?FlanSpan
 * }} Binding
 * A binding as the walk tracks it: what {@link UnusedBinding} has, whether
 * it is marked `unused`, and whether anything reads it.
 */

/**
 * The analysis of bindings which are never used, as the manual's page on
 * declarations describes it (its section "Unused bindings"): every name a
 * program binds must be read somewhere in its scope, unless its definition
 * is marked `unused`, and a definition so marked must not be. An assignment is
 * not a read. The bindings which count are the `const` and `let` declarations,
 * the function and class statements, the declared arguments, the catch names,
 * the imports (a namespace import counts as read through any reference to it,
 * `ns.name`), and a class's private members: its instance and static variables,
 * its member classes, and its helper functions (read by name in its code, or a
 * static one as `class.x` or `C.x`). The rest are not bindings of a program's
 * own, and do not count: a placeholder argument (`-`), which binds no name; a
 * method, which a message reaches; a function expression's, a helper
 * function's, or a class's own name inside its own code, written in any of
 * those ways, so that a function which only calls itself is unused; a top-level
 * program's arguments, which its run binds; and the universal prelude's
 * `intrinsics`. A module's exported definitions, and a program's top-level
 * function `main` (which its vat calls), are read by definition. A binding the
 * parser makes up in a desugaring (a constructor's renamed argument, say)
 * counts as any other does, and is read by the code made with it.
 */
export class UnusedBindings {
  /**
   * @type {Array<Map<string, ?Binding>>} The scopes, outermost first: each
   * name bound, to its binding, or to `null` for a binding which does not
   * count.
   */
  #scopes = [];

  /**
   * @type {Array<{ ownName: ?string, statics: Map<string, Binding> }>} The
   * classes whose code the walk is in, outermost first: each class's own
   * name, if it has one, and its static variables' and static helper
   * functions' bindings, which a class-side reference (`StaticRef`) reads.
   */
  #classes = [];

  /**
   * @type {Set<Binding>} The bindings of the static member classes and the
   * helper functions whose own code the walk is in, where a reference to one
   * does not count as a use of it, however it is written (`f`, `class.f`, or
   * `C.f`).
   */
  #inCodeOf = new Set();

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
   * @param {ReadonlyArray<string|number>} path Its definition's path.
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
   * @returns {?Binding} The binding, or `null` if it is not one which counts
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
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   */
  #walk(node, path, outerSpan) {
    const span = node.span ?? outerSpan;
    const walk = (/** @type {*} */ n, /** @type {string|number} */ a,
        /** @type {string|number|undefined} */ b = undefined,
        /** @type {string|number|undefined} */ c = undefined) =>
      this.#walk(n, /** @type {*} */ (AstWalk.step(/** @type {*} */ (path),
        a, b, c)), span);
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
            [...path, 'vars', i], v.span ?? span, v);
        }

        for (const [i, f] of node.funcs.entries()) {
          this.#declare(/** @type {string} */ (f.name),
            (f.kind === 'class') ? 'class' : 'function', f.unused,
            [...path, 'funcs', i], f.span ?? span, f);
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
              catchArg.unused,
              [...path, 'catchArg'], catchArg.span ?? span);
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
        this.#noteUse(this.#lookup(node.name));
        break;
      }

      case 'varSet': {
        // An assignment is not a read of its variable.
        const { expr } = node;
        const binding  = this.#lookup(node.name);

        if ((expr.kind === 'class')
            && (binding?.what === UnusedBindings.#STATIC_MEMBER_CLASS)) {
          // The making of a static member class, which its slot is assigned.
          this.#walkClass(expr, [...path, 'expr'], expr.span ?? span, binding);
        } else {
          walk(expr, 'expr');
        }
        break;
      }

      case 'staticRef': {
        walk(node.target, 'target');
        this.#readStatic(node);
        break;
      }

      case 'call': {
        walk(node.target, 'target');
        walk(node.message, 'message');
        break;
      }

      case 'message': {
        walkAll(node.args, 'args');
        this.#walkKeywords(node.keywords, walk);
        break;
      }

      case 'guardCheck': {
        walk(node.expr, 'expr');
        walk(node.guard, 'guard');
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
      case 'moduleExport':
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
   * @param {ReadonlyArray<string|number>} path Its path.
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
      const at       = [...path, 'imports', i];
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
      this.#walkFunction(body, [...path, 'body'], span, false);
    } else {
      this.#walk(body, [...path, 'body'], span);
    }

    this.#scopes.pop();
  }

  /**
   * Walks a function: its declared arguments, and its own name if it binds
   * one, are bound in its expression.
   *
   * @param {*} node The function.
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {boolean} argsCount Whether its declared arguments are bindings
   *   which count (not a top-level program's, which its run binds).
   * @param {?Binding} [helper] Its binding, if it is a helper function, in
   *   whose code a reference to it does not count as a use of it; or `null`
   *   (the default). Its guards are not in its code.
   */
  #walkFunction(node, path, outerSpan, argsCount, helper = null) {
    const span = node.span ?? outerSpan;

    // Each argument's guard and the result guard resolve in the scope around
    // the function, so they read bindings from that scope, not its declared
    // arguments or a function expression's own name.
    for (const [i, a] of node.args.entries()) {
      if (a.guard !== null) {
        this.#walk(a.guard, [...path, 'args', i, 'guard'], a.span ?? span);
      }
    }

    if (node.resultGuard !== null) {
      this.#walk(node.resultGuard, [...path, 'resultGuard'], span);
    }

    this.#walkOwnCode(helper, () => {
      this.#walkFunctionCode(node, path, span, argsCount);
    });
  }

  /**
   * Helps {@link #walkFunction}: walks a function's code.
   *
   * @param {*} node The function.
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {?FlanSpan} span Its span, or the nearest around.
   * @param {boolean} argsCount As in {@link #walkFunction}.
   */
  #walkFunctionCode(node, path, span, argsCount) {
    this.#scopes.push(new Map());

    if (node.ownName !== null) {
      this.#declare(node.ownName, null, false, path, span);
    }

    for (const [i, a] of node.args.entries()) {
      // A placeholder binds no name.
      if (a.name !== null) {
        this.#declare(a.name, argsCount ? 'argument' : null, a.unused,
          [...path, 'args', i], a.span ?? span);
      }
    }

    this.#walk(node.expr, [...path, 'expr'], span);
    this.#scopes.pop();
  }

  /**
   * Walks a class: its superclass expression in the scope around it, and
   * its code in a scope which binds `this`, `class`, its own name, and its
   * private members.
   *
   * @param {*} node The class.
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {?FlanSpan} span Its span, or the nearest around.
   * @param {?Binding} [slot] The binding of its slot, for a static member
   *   class, or `null` (the default) for any other.
   */
  #walkClass(node, path, span, slot = null) {
    this.#walk(node.superclass, [...path, 'superclass'], span);
    this.#walkOwnCode(slot, () => { this.#walkClassCode(node, path, span); });
  }

  /**
   * Helps {@link #walkClass}: walks a class's code.
   *
   * @param {*} node The class.
   * @param {ReadonlyArray<string|number>} path Its path.
   * @param {?FlanSpan} span Its span, or the nearest around.
   */
  #walkClassCode(node, path, span) {
    this.#scopes.push(new Map());

    for (const name of [Class.THIS_NAME, Class.CLASS_NAME, node.name]) {
      if (name !== null) {
        this.#declare(name, null, false, path, span);
      }
    }

    /** @type {Map<string, Binding>} */
    const statics = new Map();
    const member  = (/** @type {*} */ m, /** @type {string} */ what,
        /** @type {string} */ field, /** @type {number} */ i,
        isStatic = false) => {
      const binding = this.#declare(m.name, what, m.unused ?? false,
        [...path, field, i], m.span ?? span);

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
      member(v,
        v.memberClass
          ? UnusedBindings.#STATIC_MEMBER_CLASS
          : 'static variable',
        'staticVars', i, true);
    }

    for (const [i, f] of node.staticFuncs.entries()) {
      member(f, 'static helper function', 'staticFuncs', i, true);
    }

    this.#classes.push({ ownName: node.name, statics });

    for (const [i, v] of node.instanceVars.entries()) {
      if (v.guard !== null) {
        this.#walk(v.guard, [...path, 'instanceVars', i, 'guard'],
          v.span ?? span);
      }
    }

    for (const [i, v] of node.staticVars.entries()) {
      if (v.guard !== null) {
        this.#walk(v.guard, [...path, 'staticVars', i, 'guard'],
          v.span ?? span);
      }
    }

    for (const field of ['instanceConstructor', 'staticConstructor']) {
      this.#walkFunction(node[field], [...path, field], span, true);
    }

    for (const field of ['instanceMethods', 'instanceFuncs', 'staticMethods',
      'staticFuncs']) {
      // A helper function binds no name of its own in its code, where its name
      // is the class's binding of it. A method's name is not a binding.
      const isHelper = (field === 'instanceFuncs') || (field === 'staticFuncs');

      for (const [i, f] of node[field].entries()) {
        this.#walkFunction(f, [...path, field, i], span, true,
          isHelper ? this.#lookup(f.name) : null);
      }
    }

    this.#classes.pop();
    this.#scopes.pop();
  }

  /**
   * Walks code which is a definition's own, in which a reference to it does not
   * count as a use of it.
   *
   * @param {?Binding} binding The definition's binding, or `null` if the code
   *   is not a definition's.
   * @param {() => void} walk Function which walks the code.
   */
  #walkOwnCode(binding, walk) {
    if (binding === null) {
      walk();
    } else {
      this.#inCodeOf.add(binding);
      walk();
      this.#inCodeOf.delete(binding);
    }
  }

  /**
   * Notes a reference to a binding, which is a use of it but in its own code.
   *
   * @param {?Binding} binding The binding, or `null` for one which does not
   *   count.
   */
  #noteUse(binding) {
    if ((binding !== null) && !this.#inCodeOf.has(binding)) {
      binding.used = true;
    }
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

      if ((target.name === Class.CLASS_NAME) || (target.name === cls.ownName)) {
        this.#noteUse(cls.statics.get(node.name) ?? null);
        return;
      }
    }
  }

  /**
   * Gets the bindings found which break the rule, in the order the walk
   * declared them.
   *
   * @returns {Array<UnusedBinding>} The bindings.
   */
  #allFound() {
    return this.#bindings.filter((b) => (b.used === b.marked)).map((b) =>
      Object.freeze({
        kind: b.marked ? 'markedUsed' : 'unused',
        what: b.what,
        name: b.name,
        path: Object.freeze([...b.path]),
        span: b.span
      }));
  }

  //
  // Static members
  //

  /** @type {string} What a static member class is, as an error names it. */
  static #STATIC_MEMBER_CLASS = 'static member class';

  /** @type {string} The name of the function a program's vat calls. */
  static #MAIN = 'main';

  /**
   * Finds the bindings in a tree (a program's, or any node's) which break the
   * rule, as the class header describes it.
   *
   * @param {FlanNode} node The root.
   * @param {{ allowUnusedTopBlocks?: ?Readonly<Set<Block>>,
   *   allowUnusedImports?: boolean }} [options] Options for REPL entries whose
   *   top-level definitions or imports persist to later entries.
   * @returns {Array<UnusedBinding>} All of them, in order.
   */
  static allOf(node, options = {}) {
    if (typeof node?.kind !== 'string') {
      throw FlanArgError.mustBe('node', 'a node of a parsed program');
    }

    const {
      allowUnusedTopBlocks = null,
      allowUnusedImports   = false
    } = options;
    const walker = new UnusedBindings(allowUnusedTopBlocks, allowUnusedImports);

    walker.#scopes.push(new Map());
    walker.#walk(node, [], null);

    return walker.#allFound();
  }

  /**
   * Finds the first of what {@link #allOf} does.
   *
   * @param {FlanNode} node The root.
   * @param {{ allowUnusedTopBlocks?: ?Readonly<Set<Block>>,
   *   allowUnusedImports?: boolean }} [options] As in {@link #allOf}.
   * @returns {?UnusedBinding} The first, or `null` if there is none.
   */
  static firstOf(node, options = {}) {
    return UnusedBindings.allOf(node, options)[0] ?? null;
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

  static {
    Object.freeze(this);
  }
}
