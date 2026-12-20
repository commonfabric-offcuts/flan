import { DocText } from './DocText.js';
import { GuardTypes } from './GuardTypes.js';
import { ModuleText } from './ModuleText.js';
import { ReferenceArg } from './ReferenceArg.js';
import { ReferenceConst } from './ReferenceConst.js';
import { ReferenceFunction } from './ReferenceFunction.js';
import { ReferenceNamespace } from './ReferenceNamespace.js';
import { ReferenceProblems } from './ReferenceProblems.js';
import { SkeletonChecker } from './SkeletonChecker.js';

/**
 * @typedef {{ FabricFunction: *, FlanParser: *, TopLevelBlocks: *,
 *   Block?: *, FabricGuard?: *, FabricRecord?: *, FlanSyntaxError?: *,
 *   ImportSources?: *, Program?: *, VarRef?: *, Vat?: * }} ReaderLibrary
 * The classes of the `flan` library which the readers use. Those which may be
 * left out are just for a skeleton's constants, but for `FlanSyntaxError`,
 * which is for `NamespaceReader`.
 */
/**
 * @typedef {{ scheme: string, name: string, sourcePath: string, text: string,
 *   builtInNames: ReadonlyArray<string>,
 *   skeletonOf?: ?ReadonlyMap<string, *>, isBesideModule?: boolean,
 *   skeleton?: ?ReferenceNamespace }} TypeModuleFacts
 * A module to read: its source's scheme and name, the path of its file
 * relative to the project directory, its text, the names of the built-in
 * members its source has beside what it exports, and, for a skeleton, the
 * built-in members it declares, by name (`null`, the default, for a module
 * which is no skeleton). For a source with both a module and a skeleton, also
 * whether this is the skeleton (`false` by default), or, for the module, what
 * was read of the skeleton (`null` by default).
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
    const { sourcePath, text } = module;

    this.#library = library;
    this.#module  = module;
    this.#text    = new ModuleText(text);
    this.#program =
      library.FlanParser.parseModule(text, sourcePath, { docs: true });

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
      scheme, name, sourcePath, builtInNames, skeletonOf = null,
      isBesideModule = false, skeleton = null
    } = this.#module;
    const doc     = isBesideModule
      ? this.#noDocOf(this.#program.doc)
      : this.#docOf(this.#program.doc, 'the module');
    const exports = this.#program.exports
      .map((exported) => this.#exportOf(this.#definitions.get(exported)));

    if (skeletonOf !== null) {
      new SkeletonChecker(this.#library, {
        program:    this.#program,
        text:       this.#text,
        guardTypes: this.#guardTypes,
        builtIns:   skeletonOf
      }).problems().forEach((problem) => this.#addProblem(problem));
    }

    if (this.#problems.length !== 0) {
      throw new ReferenceProblems(this.#problems);
    }

    return new ReferenceNamespace({
      scheme, name, sourcePath, doc, exports, builtInNames,
      isSkeleton: skeletonOf !== null,
      skeleton
    });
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
   * @returns {ReferenceFunction} The function.
   */
  #functionOf({ name, args, resultGuard, resultOpt, doc, resultDoc }) {
    const owner      = `\`${name}()\``;
    const isVoid     = (resultGuard?.kind === 'voidGuard');
    const isOptional = (resultGuard?.kind === 'optionalGuard');
    const guard      = isOptional ? resultGuard.guard : resultGuard;

    // With no result guard, `resultOpt` says whether a call may produce
    // `void`, and so whether there may be nothing to document.
    if ((resultDoc === null)
        && !(isVoid || ((resultGuard === null) && resultOpt))) {
      this.#addProblem(`No doc of the result of ${owner}`);
    }

    return new ReferenceFunction({
      name,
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
   * Checks that a skeleton beside a module has no doc comment of its own.
   *
   * @param {?string} doc Its text, or `null` if there is none.
   * @returns {string} The empty string.
   */
  #noDocOf(doc) {
    if (doc !== null) {
      this.#addProblem('Cannot have a doc comment on the skeleton beside a '
        + 'module: the namespace\'s is the module\'s');
    }

    return '';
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
