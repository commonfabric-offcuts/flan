import { BuiltInClass } from './BuiltInClass.js';
import { ClassSkeletonChecker } from './ClassSkeletonChecker.js';
import { DocText } from './DocText.js';
import { GuardTypes } from './GuardTypes.js';
import { ModuleText } from './ModuleText.js';
import { RecordFields } from './RecordFields.js';
import { ReferenceArg } from './ReferenceArg.js';
import { ReferenceClass } from './ReferenceClass.js';
import { ReferenceConst } from './ReferenceConst.js';
import { ReferenceFunction } from './ReferenceFunction.js';
import { ReferenceKind } from './ReferenceKind.js';
import { ReferenceNamespace } from './ReferenceNamespace.js';
import { ReferenceProblems } from './ReferenceProblems.js';
import { SkeletonChecker } from './SkeletonChecker.js';

/**
 * @typedef {{ FabricFunction: *, FlanParser: *, TopLevelBlocks: *,
 *   Block?: *, FabricGuard?: *, FabricRecord?: *, FlanRuntimeError?: *,
 *   FlanSyntaxError?: *, ImportSources?: *, Program?: *, UniversalPrelude?: *,
 *   VarRef?: *, Vat?: * }} ReaderLibrary
 * The classes of the `flan` library which the readers use. Those which may be
 * left out are just for a skeleton's constants, but for `FlanSyntaxError`,
 * which is for `NamespaceReader`.
 */
/**
 * @typedef {{ scheme: string, name: string, sourcePath: string, text: string,
 *   skeletonOf?: ?ReadonlyMap<string, *>, isBesideModule?: boolean,
 *   classes?: ReadonlyArray<ReferenceClass>,
 *   undeclaredClassNames?: ReadonlyArray<string>,
 *   skeleton?: ?ReferenceNamespace,
 *   builtInClass?: ?BuiltInClass }} TypeModuleFacts
 * A module to read: its source's scheme and name, the path of its file
 * relative to the project directory, and its text. The rest is by what kind of
 * module it is, and left out for the others:
 *
 * * For a source's skeleton, the built-in members it declares, by name, a class
 *   as its `BuiltInClass`, and a value which has methods beyond those of its
 *   class as its `BuiltInValue`; whether there is a module beside it (`false`
 *   by default); and the source's classes, those which have a skeleton, as read
 *   from it, and the names of those which have none.
 * * For a module beside a skeleton, what was read of the skeleton.
 * * For the skeleton of one class, the class.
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
    const {
      sourcePath, text, skeletonOf = null, builtInClass = null
    } = module;

    this.#library = library;
    this.#module  = module;
    this.#text    = new ModuleText(text);
    this.#program =
      library.FlanParser.parseModule(text, sourcePath, {
        docs:     true,
        builtIns: (builtInClass === null)
          ? [...(skeletonOf?.keys() ?? [])]
          : [builtInClass.name]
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
      scheme, name, sourcePath, skeletonOf = null, isBesideModule = false,
      classes, undeclaredClassNames, skeleton
    } = this.#module;
    const doc     = isBesideModule
      ? this.#noDocOf(this.#program.doc)
      : this.#docOf(this.#program.doc, 'the module');
    const exports = this.#program.exports
      .map((exported) => this.#exportOf(this.#definitions.get(exported)));
    const kinds   = (skeletonOf === null) ? [] : this.#kinds();

    if (skeletonOf !== null) {
      this.#checkSkeleton(skeletonOf);
    }

    this.#throwIfProblems();

    return new ReferenceNamespace({
      scheme, name, sourcePath, doc, exports, kinds, skeleton, classes,
      undeclaredClassNames,
      isSkeleton: skeletonOf !== null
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
        : this.#constructorOf(construct, owner),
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
   * Checks that the doc comment of a class's member ends with an example.
   *
   * @param {?string} doc The text, or `null` if there is none, which is
   *   reported as such.
   * @param {string} owner What it documents, as a problem names it.
   */
  #checkExample(doc, owner) {
    if ((doc !== null)
        && !/^ *(?:`{3,}|~{3,})console$/m.test(new DocText(doc).parts.examples)) {
      this.#addProblem(`No example in the doc comment of ${owner}: a `
        + '`console` block must end its description');
    }
  }

  /**
   * Reads a class's constructor. It gives no value, and so has no doc of a
   * result.
   *
   * @param {*} node The `Function` node.
   * @param {string} className The class, as a problem names it.
   * @returns {ReferenceFunction} The constructor, named `constructor`.
   */
  #constructorOf({ args, doc }, className) {
    const owner = `the constructor of ${className}`;

    this.#checkExample(doc, owner);

    return new ReferenceFunction({
      name:             'constructor',
      args:             args.map((arg) => this.#argOf(arg, owner)),
      resultType:       null,
      resultIsOptional: false,
      doc:              this.#docOf(doc, owner),
      resultDoc:        null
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
        // No value is of a kind's class, so we give the one which it extends,
        // which is the value's. The parser gives a class with no `extends` a
        // superclass with no span.
        const over  = this.#kindOf(node)?.superclass;

        return new ReferenceConst({
          name:       node.name,
          type:       this.#typeOf(over?.span ? over : node.guard, owner),
          isOptional: node.opt,
          doc:        this.#valueDocOf(node.doc, owner),

          isInPrelude: this.#library.UniversalPrelude?.has(node.name) ?? false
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
   * @param {boolean} [isValueDoc] Whether its doc is about what it gives, as a
   *   getter's is, so that its result needs no doc (`false`, by default).
   * @returns {ReferenceFunction} The function.
   */
  #functionOf({ name, args, resultGuard, resultOpt, doc, resultDoc },
      owner = `\`${name}()\``, isValueDoc = false) {
    const isVoid     = (resultGuard?.kind === 'voidGuard');
    const isOptional = (resultGuard?.kind === 'optionalGuard');
    const guard      = isOptional ? resultGuard.guard : resultGuard;

    // With no result guard, `resultOpt` says whether a call may produce
    // `void`, and so whether there may be nothing to document.
    if (!isValueDoc && (resultDoc === null)
        && !(isVoid || ((resultGuard === null) && resultOpt))) {
      this.#addProblem(`No doc of the result of ${owner}`);
    }

    return new ReferenceFunction({
      name,
      args:             args.map((arg) => this.#argOf(arg, owner)),
      resultType:       isVoid ? 'void' : this.#typeOf(guard, owner),
      resultIsOptional: isOptional,
      doc:              isValueDoc
        ? this.#valueDocOf(doc, owner)
        : this.#docOf(doc, owner),
      resultDoc:        (resultDoc === null)
        ? null
        : new DocText(resultDoc).text
    });
  }

  /**
   * Gets the kind of value which a constant of a skeleton is.
   *
   * @param {*} node The constant's `VarDef` node.
   * @returns {*} The kind's `Class` node, or `null` if the constant has no
   *   methods beyond those of its class.
   */
  #kindOf({ guard }) {
    const node = this.#definitions.get(guard?.name);

    return ((node?.kind === 'class')
        && !this.#program.exports.includes(node.name))
      ? node
      : null;
  }

  /**
   * Reads the kinds of value which a skeleton declares (see `ReferenceKind`),
   * each a class which it does not export.
   *
   * @returns {Array<ReferenceKind>} The kinds.
   */
  #kinds() {
    const { exports } = this.#program;

    return [...this.#definitions.values()]
      .filter(({ kind, name }) => (kind === 'class') && !exports.includes(name))
      .map((node) => new ReferenceKind({
        constantNames: exports.filter((name) =>
          this.#kindOf(this.#definitions.get(name)) === node),
        doc:           this.#docOf(node.doc, `\`${node.name}\``),
        methods:       node.instanceMethods.map((m) =>
          this.#methodOf(m, node.name))
      }));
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

    this.#checkExample(node.doc, owner);

    return this.#functionOf(node, owner, isGetter);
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

  /**
   * Gets the text of the doc comment of a value, a constant or what a getter
   * gives, as {@link ModuleReader.#docOf} does, checking also the list of the
   * value's fields, if the text has one (see `RecordFields`).
   *
   * @param {?string} doc The text, or `null` if there is none.
   * @param {string} owner What it documents, as a problem names it.
   * @returns {string} The text, without blank lines at its ends.
   */
  #valueDocOf(doc, owner) {
    const { description } = new DocText(doc ?? '').parts;

    for (const item of new RecordFields(description).malformed) {
      this.#addProblem(`The doc of ${owner} has \`\` ${item} \`\` in a list `
        + 'of fields, where each item must begin with the field\'s key and '
        + 'type');
    }

    return this.#docOf(doc, owner);
  }

  static {
    Object.freeze(this);
  }
}
