import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { OwnlessFunctions } from '#p/OwnlessFunctions';
import { Project } from '#x/Project';
import { TopLevelBlocks } from '#x/TopLevelBlocks';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/Import').Import} Import */
/** @typedef {import('#x/ModuleExport').ModuleExport} ModuleExport */

/**
 * A program, per the manual's page on programs: what a parse of a whole program
 * gives, the root of its tree and never inside one. It has the program's
 * imports, and its body, the expression the program evaluates: the block a
 * `flan` program is (or, for `flan --eval`, possibly a lone expression), or the
 * function a top-level program, as `fvi` runs one, is. The imports bind their
 * names around the body, each as a `const` would,
 * `const <name> = <source>[@<key>]`, found once, when the program is prepared;
 * the body is a scope inside theirs. Which sources there are, and what each
 * binds, is up to whatever prepares the program; a source or a key it does not
 * have is an error then, before anything is evaluated. A program is not an
 * expression: nothing evaluates to one. Make one with {@link Program.of}.
 *
 * A program may have the declaration of its project, its `project` (see
 * {@link Project}), which only one that `flan` runs from a file can use.
 *
 * A program may carry its file's doc comment's text, its `doc` (see the
 * manual's page on doc comments), which the parser keeps only when asked to.
 *
 * A module's program has `exports`: the names of what it exports, each a
 * `const`, function, or class defined at its top level (see {@link
 * TopLevelBlocks}), whose values, once its body has run, are what an import
 * of the module binds. A program which is not a module's has none.
 *
 * A module's program, or a project file's, may have `moduleExports`: the
 * modules directly in it which it offers to whoever can import from it.
 *
 * As a value, it is the pickle `core.flan.ast.Program@1 { project?, imports?,
 * moduleExports?, body, exports?, doc? }`, `imports`, `moduleExports`, and
 * `exports` (an array of `symbol`s) only if not empty, and `project`, a
 * `record`, and `doc`, a `string`, only if it has one (see the manual's page on
 * Flan AST types).
 */
export class Program extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {ReadonlyArray<Import>} The imports, in order. */
  #imports;

  /** @type {FlanExpression} The body. */
  #body;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /** @type {ReadonlyArray<string>} The names exported, in order. */
  #exports;

  /** @type {ReadonlyArray<ModuleExport>} The modules exported, in order. */
  #moduleExports;

  /** @type {?Project} The project declared, or `null` for none. */
  #project;

  /**
   * Constructs an instance. Use {@link Program.of} (or `FlanParser`) rather
   * than calling this directly.
   *
   * @param {Array<Import>} imports The imports, in order, possibly none. No
   *   name may be bound by two of them.
   * @param {FlanExpression} body The body, an expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The file's doc comment's text, or `null` (the
   *   default) for none.
   * @param {Array<string>} [exports] The names exported, in order, each
   *   defined at the body's top level (see {@link Program.exportProblemOf});
   *   none by default.
   * @param {?Project} [project] The project declared, or `null` (the default)
   *   for none. A module's program, one with `exports`, has none.
   * @param {Array<ModuleExport>} [moduleExports] The modules exported, in
   *   order, none of them twice; none by default.
   */
  constructor(imports, body, span = null, doc = null, exports = [],
      project = null, moduleExports = []) {
    if (!Array.isArray(imports)
        || !imports.every((i) => i?.kind === 'import')) {
      throw FlanArgError.mustBe('imports', 'Array<Import>');
    } else if (!AstPayload.isExpression(body)) {
      throw FlanArgError.mustBe('body', AstPayload.EXPRESSION_TYPES);
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('doc', 'string|null');
    } else if (!Array.isArray(exports)
        || !exports.every((e) => typeof e === 'string')) {
      throw FlanArgError.mustBe('exports', 'Array<string>');
    } else if (Program.exportProblemOf(body, exports) !== null) {
      throw FlanArgError.mustBe('exports',
        'names of `const`s, functions, and classes the body defines at its '
        + 'top level, each once');
    } else if ((exports.length !== 0) && Program.hasTopResult(body)) {
      throw FlanArgError.mustBe('body',
        'a block with no result at its top level, with `exports`');
    } else if ((project !== null) && !(project instanceof Project)) {
      throw FlanArgError.mustBe('project', 'Project|null');
    } else if ((project !== null) && (exports.length !== 0)) {
      throw FlanArgError.mustBe('project', '`null`, with `exports`');
    } else if (!Array.isArray(moduleExports)
        || !moduleExports.every((e) => e?.kind === 'moduleExport')
        || (new Set(moduleExports.map(({ name }) => name)).size
          !== moduleExports.length)) {
      throw FlanArgError.mustBe('moduleExports',
        'Array<ModuleExport>, without one name twice');
    }

    const names = new Set();

    for (const name of Program.declaredNamesOf(imports)) {
      if (names.has(name)) {
        throw FlanArgError.mustBe('imports',
          'without two declarations of one name');
      }
      names.add(name);
    }

    const theImports = Object.freeze([...imports]);
    const theExports = Object.freeze([...exports]);
    const theModules = Object.freeze([...moduleExports]);
    const theSpan    = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [];

    if (theImports.length !== 0) {
      fields.push(['imports', AstPayload.array(theImports)]);
    }

    if (theModules.length !== 0) {
      fields.push(['moduleExports', AstPayload.array(theModules)]);
    }

    fields.push(['body', body]);

    if (theExports.length !== 0) {
      fields.push(['exports',
        AstPayload.array(theExports.map((e) => AstPayload.symbol(e)))]);
    }

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (project !== null) {
      fields.push(['project', project.toRecord()]);
    }

    super(Program.TAG, AstPayload.payload(fields, theSpan));

    this.#imports       = theImports;
    this.#body          = body;
    this.#doc           = doc;
    this.#exports       = theExports;
    this.#moduleExports = theModules;
    this.#project       = project;
    this.#span          = theSpan;

    if (body.kind === 'function') {
      // A top-level program's function, whose arguments its run binds,
      // binds no name of its own.
      OwnlessFunctions.note(/** @type {*} */ (body));
    }
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The body. */
  get body() {
    return this.#body;
  }

  /** @returns {?string} The file's doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /**
   * @returns {ReadonlyArray<string>} The names exported, in order; none for
   * a program which is not a module's. Frozen.
   */
  get exports() {
    return this.#exports;
  }

  /** @returns {ReadonlyArray<Import>} The imports, in order. */
  get imports() {
    return this.#imports;
  }

  /**
   * @returns {ReadonlyArray<string>} The names the imports bind, in order.
   * A namespace import's name is not among them, since nothing binds it (each
   * of its references is a binding of its own).
   */
  get importedNames() {
    return this.#imports.flatMap((i) => i.bindings.map((b) => b.name));
  }

  /** @returns {'program'} The kind of node this is. */
  get kind() {
    return 'program';
  }

  /**
   * @returns {ReadonlyArray<ModuleExport>} The modules exported, in order.
   * Frozen.
   */
  get moduleExports() {
    return this.#moduleExports;
  }

  /** @returns {?Project} The project declared, or `null` for none. */
  get project() {
    return this.#project;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /**
   * @type {string} The keyword which marks a module's statement as
   * exported.
   */
  static EXPORT_KEYWORD = 'export';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Program');

  /**
   * Gets every name some imports declare: each name a binding binds, and
   * each namespace import's name.
   *
   * @param {ReadonlyArray<Import>} imports The imports.
   * @returns {Array<string>} The names, in order.
   */
  static declaredNamesOf(imports) {
    return imports.flatMap((i) => [
      ...((i.namespace === null) ? [] : [i.namespace]),
      ...i.bindings.map((b) => b.name)
    ]);
  }

  /**
   * Gets what is wrong with a program's exports, if anything: each must be
   * the name of a `const`, function, or class which the body, a block,
   * defines at its top level (see {@link TopLevelBlocks}), and which must have
   * a value, and none may be given twice. (A program with exports, a
   * module's, has no result either: see {@link Program.hasTopResult}.)
   *
   * @param {FlanExpression} body The body.
   * @param {ReadonlyArray<string>} exports The names exported.
   * @returns {?{ index: number, name: string, problem: string }} The first
   *   problem (the index of the export, its name, and what is wrong, as an
   *   error says it), or `null` if there is none.
   */
  static exportProblemOf(body, exports) {
    if (exports.length === 0) {
      return null;
    }

    const definitions = (body.kind === 'block')
      ? TopLevelBlocks.definitionsOf(/** @type {*} */ (body))
      : [];
    const seen        = new Set();

    for (const [index, name] of exports.entries()) {
      const found = definitions.find((d) => d.name === name);
      let   problem = null;

      if (seen.has(name)) {
        problem = 'is exported twice';
      } else if (found === undefined) {
        problem = 'is not defined at the program\'s top level';
      } else if ((found.kind === 'varDef') && found.mutable) {
        problem = 'is a `let`, which cannot be exported';
      } else if ((found.kind === 'varDef') && found.opt) {
        problem = 'is an optional declaration, which cannot be exported';
      }

      if (problem !== null) {
        return { index, name, problem };
      }

      seen.add(name);
    }

    return null;
  }

  /**
   * Indicates whether a program's body has a result at its top level: is a
   * block whose innermost top-level block (see {@link TopLevelBlocks}) has
   * one, or is not a block at all. A module's has none, since it gives what
   * it exports.
   *
   * @param {FlanExpression} body The body.
   * @returns {boolean} Whether it has one.
   */
  static hasTopResult(body) {
    return (body.kind !== 'block')
      || (/** @type {*} */ (TopLevelBlocks.chainOf(/** @type {*} */ (body))
        .at(-1)).result !== null);
  }

  /**
   * Makes a pickle.
   *
   * @param {Array<Import>} imports The imports, in order, possibly none.
   * @param {FlanExpression} body The body, an expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The file's doc comment's text, or `null` (the
   *   default) for none.
   * @param {Array<string>} [exports] The names exported, in order; none by
   *   default.
   * @param {?Project} [project] The project declared, or `null` (the default)
   *   for none.
   * @param {Array<ModuleExport>} [moduleExports] The modules exported, in
   *   order; none by default.
   * @returns {Program} The instance.
   */
  static of(imports, body, span = null, doc = null, exports = [],
      project = null, moduleExports = []) {
    return new Program(
      imports, body, span, doc, exports, project, moduleExports);
  }

  static {
    Object.freeze(this);
  }
}
