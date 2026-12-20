import { BuiltInClass } from './BuiltInClass.js';
import { ClassSkeletonChecker } from './ClassSkeletonChecker.js';
import { DocText } from './DocText.js';
import { GuardTypes } from './GuardTypes.js';
import { ModuleText } from './ModuleText.js';
import { ReferenceArg } from './ReferenceArg.js';
import { ReferenceClass } from './ReferenceClass.js';
import { ReferenceConst } from './ReferenceConst.js';
import { ReferenceFunction } from './ReferenceFunction.js';
import { ReferenceNamespace } from './ReferenceNamespace.js';
import { ReferenceProblems } from './ReferenceProblems.js';
import { SkeletonChecker } from './SkeletonChecker.js';

/**
 * @typedef {{ FabricFunction: *, FlanParser: *, TopLevelBlocks: * }}
 * ReaderLibrary
 * The classes of the `flan` library which a reader uses: `@this/data-model`'s
 * `FabricFunction`, `@this/flan-parse`'s `FlanParser`, and `@this/flan-ast`'s
 * `TopLevelBlocks`.
 */
/**
 * @typedef {{ scheme: string, name: string, sourcePath: string, text: string,
 *   builtInNames: ReadonlyArray<string>,
 *   skeletonOf?: ?ReadonlyMap<string, *>,
 *   builtInClass?: ?BuiltInClass,
 *   classes?: ReadonlyArray<ReferenceClass> }} TypeModuleFacts
 * A module to read: its source's scheme and name, the path of its file
 * relative to the project directory, its text, the names of the built-in
 * members its source has beside what it exports; for a skeleton, the built-in
 * members it declares, by name, a class as its `BuiltInClass` (`null`, the
 * default, for a module which is no skeleton); for a skeleton of one class, the
 * class (`null`, the default, for any other module); and the source's classes
 * which have a skeleton, as read from it (none, by default).
 */

/**
 * The reading of one system Flan module into the reference's model, a
 * `ReferenceNamespace`, from its AST, with the docs. It checks that nothing
 * exported is without its docs, and that a skeleton declares what is built in
 * (see `SkeletonChecker`). Runtime-neutral: callers hand in the parts of the
 * library it uses.
 */
export class ModuleReader {
  /** @type {ReaderLibrary} The library. */
  #library;

  /** @type {TypeModuleFacts} The module. */
  #module;

  /** @type {ModuleText} Its text. */
  #text;

  /** @type {*} The module's `Program` node. */
  #program;

  /** @type {Map<string, *>} Its top-level definitions, by name. */
  #definitions;

  /** @type {GuardTypes} The types of its guards. */
  #guardTypes;

  /** @type {Array<string>} The problems found so far. */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {ReaderLibrary} library The library.
   * @param {TypeModuleFacts} module The module.
   */
  constructor(library, module) {
    const { sourcePath, text, builtInClass = null } = module;

    this.#library = library;
    this.#module  = module;
    this.#text    = new ModuleText(text);
    this.#program =
      library.FlanParser.parseModule(text, sourcePath, {
        docs:           true,
        builtInClasses: (builtInClass === null) ? [] : [builtInClass.name]
      });

    const definitions =
      library.TopLevelBlocks.definitionsOf(this.#program.body);

    this.#definitions =
      new Map(definitions.map((node) => [node.name, node]));
    this.#guardTypes  = new GuardTypes(this.#text, this.#program, definitions);

    Object.freeze(this);
  }

  /**
   * Reads the module.
   *
   * @returns {ReferenceNamespace} The namespace.
   * @throws {ReferenceProblems} Thrown if the reference cannot be made from
   *   the module as it is.
   */
  read() {
    const {
      scheme, name, sourcePath, builtInNames, skeletonOf = null, classes = []
    } = this.#module;
    const doc     = this.#docOf(this.#program.doc, 'the module');
    const exports = this.#program.exports
      .map((exported) => this.#exportOf(this.#definitions.get(exported)));

    if (skeletonOf !== null) {
      this.#checkSkeleton(skeletonOf);
    }

    this.#throwIfProblems();

    const hasSkeleton = new Set(classes.map((cls) => cls.name));

    return new ReferenceNamespace({
      scheme, name, sourcePath, doc, exports, builtInNames,
      isSkeleton:           skeletonOf !== null,
      classes,
      undeclaredClassNames: [...(skeletonOf ?? [])]
        .filter(([key, member]) =>
          (member instanceof BuiltInClass) && !hasSkeleton.has(key))
        .map(([key]) => key)
    });
  }

  /**
   * Reads the module, as the skeleton of one class.
   *
   * @returns {ReferenceClass} The class.
   * @throws {ReferenceProblems} Thrown if the reference cannot be made from
   *   the skeleton as it is.
   */
  readClass() {
    const { sourcePath, builtInClass } = this.#module;
    const builtIn  = /** @type {BuiltInClass} */ (builtInClass);
    const { name } = builtIn;
    const node     = this.#definitions.get(name);

    this.#checkSkeleton(new Map([[name, builtIn]]));

    if (this.#program.doc !== null) {
      this.#addProblem(`Cannot have a doc comment of the file in the skeleton `
        + `of \`${name}\`, which the class's documents`);
    }

    if (!this.#program.exports.includes(name)) {
      this.#addProblem(`The skeleton must declare \`${name}\`, which is built `
        + 'in, and export it');
    }

    if (node?.kind !== 'class') {
      // One of the checks above has found the problem.
      throw new ReferenceProblems(this.#problems);
    }

    const owner     = `\`${name}\``;
    const construct = ClassSkeletonChecker.constructorElseNull(node);
    const result    = {
      builtIn,
      sourcePath,
      doc:       this.#docOf(node.doc, owner),
      construct: (construct === null)
        ? null
        : this.#functionOf(construct, `the constructor of ${owner}`, false),
      methods:   node.instanceMethods.map((m) => this.#methodOf(m, name))
    };

    this.#throwIfProblems();

    return new ReferenceClass(result);
  }

  /**
   * Notes a problem.
   *
   * @param {string} problem The problem, a clause with its subject.
   */
  #addProblem(problem) {
    const { scheme, name } = this.#module;

    this.#problems.push(`\`${scheme}:${name}\`: ${problem}.`);
  }

  /**
   * Reads an argument.
   *
   * @param {*} node The `Arg` node.
   * @param {string} owner What it is an argument of, as a problem names it.
   * @returns {ReferenceArg} The argument.
   */
  #argOf({ name, argKind: kind, key, guard, doc }, owner) {
    if ((name !== null) && (doc === null)) {
      this.#addProblem(`No doc of the argument \`${name}\` of ${owner}`);
    }

    return new ReferenceArg({
      name,
      kind,
      key,
      type: this.#typeOf(guard, owner),
      doc:  (doc === null) ? null : new DocText(doc).text
    });
  }

  /**
   * Notes what is wrong with the module as a skeleton.
   *
   * @param {ReadonlyMap<string, *>} builtIns The built-in members it declares.
   */
  #checkSkeleton(builtIns) {
    new SkeletonChecker(this.#library, {
      program:    this.#program,
      text:       this.#text,
      guardTypes: this.#guardTypes,
      builtIns
    }).problems().forEach((problem) => this.#addProblem(problem));
  }

  /**
   * Gets the text of a doc comment, checking that there is one, and that the
   * reference can use it.
   *
   * @param {?string} doc The text, or `null` if there is none.
   * @param {string} owner What it documents, as a problem names it.
   * @returns {string} The text, without blank lines at its ends.
   */
  #docOf(doc, owner) {
    const docText = new DocText(doc ?? '');

    if (docText.text === '') {
      this.#addProblem(`No doc comment on ${owner}`);
    } else if (docText.firstSentence === null) {
      this.#addProblem(`The doc comment of ${owner} must begin with a `
        + 'sentence, which the summaries use');
    } else if (docText.hasHeading) {
      this.#addProblem(`The doc comment of ${owner} cannot have a heading, `
        + 'since a page\'s headings are its entries');
    }

    return docText.text;
  }

  /**
   * Reads an export.
   *
   * @param {*} node The node of its definition.
   * @returns {*} The `ReferenceConst` or `ReferenceFunction`, or `null` for
   *   one there is no entry for yet, which is a problem.
   */
  #exportOf(node) {
    switch (node.kind) {
      case 'function': {
        return this.#functionOf(node);
      }

      case 'varDef': {
        const owner = `\`${node.name}\``;

        return new ReferenceConst({
          name:       node.name,
          type:       this.#typeOf(node.guard, owner),
          isOptional: node.opt,
          doc:        this.#docOf(node.doc, owner)
        });
      }

      default: {
        this.#addProblem(`Cannot document \`${node.name}\`, a \`${node.kind}\`: `
          + 'the reference has entries for functions and constants only');
        return null;
      }
    }
  }

  /**
   * Reads a function.
   *
   * @param {*} node The `Function` node.
   * @param {string} [owner] The function, as a problem names it.
   * @param {boolean} [needsResultDoc] Whether its result must have a doc, if
   *   it has a result (`true`, by default).
   * @returns {ReferenceFunction} The function.
   */
  #functionOf({ name, args, resultGuard, resultOpt, doc, resultDoc },
      owner = `\`${name}()\``, needsResultDoc = true) {
    const isVoid     = (resultGuard?.kind === 'voidGuard');
    const isOptional = (resultGuard?.kind === 'optionalGuard');
    const guard      = isOptional ? resultGuard.guard : resultGuard;

    // With no result guard, `resultOpt` says whether a call may produce
    // `void`, and so whether there may be nothing to document.
    if (needsResultDoc && (resultDoc === null)
        && !(isVoid || ((resultGuard === null) && resultOpt))) {
      this.#addProblem(`No doc of the result of ${owner}`);
    }

    return new ReferenceFunction({
      name:             name ?? 'constructor',
      args:             args.map((arg) => this.#argOf(arg, owner)),
      resultType:       isVoid ? 'void' : this.#typeOf(guard, owner),
      resultIsOptional: isOptional,
      doc:              this.#docOf(doc, owner),
      resultDoc:        (resultDoc === null)
        ? null
        : new DocText(resultDoc).text
    });
  }

  /**
   * Reads a method of a class. A getter's doc comment is about its value, so
   * that it has no doc of its result as well.
   *
   * @param {*} node The `Function` node.
   * @param {string} className The class's name.
   * @returns {ReferenceFunction} The method.
   */
  #methodOf(node, className) {
    const isGetter = node.name.startsWith('get ');
    const owner    = `the method \`${node.name}\` of \`${className}\``;

    if (isGetter && (node.resultDoc !== null)) {
      this.#addProblem(`Cannot have \`* returns:\` in the doc comment of ${
        owner}: a getter's doc comment is about its value`);
    }

    return this.#functionOf(node, owner, !isGetter);
  }

  /** Throws the problems found so far, if there are any. */
  #throwIfProblems() {
    if (this.#problems.length !== 0) {
      throw new ReferenceProblems(this.#problems);
    }
  }

  /**
   * Gets the type a guard is written as.
   *
   * @param {*} guard The guard's `VarRef` node, or `null` for no guard.
   * @param {string} owner What has the guard, as a problem names it.
   * @returns {?string} The type, or `null` for no guard.
   */
  #typeOf(guard, owner) {
    if (guard === null) {
      return null;
    }

    const result = this.#guardTypes.typeElseNull(guard.name);

    if (result === null) {
      this.#addProblem(`Cannot write the guard \`${guard.name}\` of ${owner} `
        + 'as a type: it is neither a class nor made of literals and classes '
        + 'with `union()`, `oneOf()`, `exact()`, and `arrayOf()`');
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
