import {
  FabricClass, FabricObject, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * @typedef {{ name: string, what: 'kind'|'module' }} CodeNeed
 * What a vat's code needs next: what there is of a name, or the module of it.
 */

/**
 * @typedef {'file'|'directory'|'plainDirectory'} NameKind What there is of a
 * name, for a loader: a module which is a file, one which is a directory, or a
 * directory which is not a module.
 */

/**
 * @typedef {{
 *   addModule: (
 *     name: string, ast: BaseFabricValue, path: ?string
 *   ) => ?CodeNeed,
 *   addName: (
 *     name: string, kind: NameKind, path: ?string, why: ?string
 *   ) => ?CodeNeed,
 *   addProgram: (program: BaseFabricValue, path: ?string) => ?CodeNeed,
 *   fail: (name: string, why: string) => void,
 *   need: ?CodeNeed
 * }} CodeLoader
 * The host side of a loader. Each method of a loader calls the one here of the
 * same name, and so does its getter `need`.
 */

/**
 * What adds code to a vat, as a value (see the manual's page on `vats`): its
 * program, and modules, each as an AST, a piece at a time. Each method gives
 * what is needed next. The vat's controller gets it from the `Vat`, by
 * `.loader`.
 */
export class FabricLoader extends FabricObject {
  /**
   * @type {() => CodeLoader} Function which gets the host side of the loader,
   * or throws if the vat has ended.
   */
  #loaderOf;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The object's `iota`, from the vat holding it.
   * @param {() => CodeLoader} loaderOf Function which gets the host side of the
   *   loader, or throws if the vat has ended.
   */
  constructor(iota, loaderOf) {
    super(iota);

    if (typeof loaderOf !== 'function') {
      throw FlanArgError.mustBe('loaderOf', 'function');
    }

    this.#loaderOf = loaderOf;
  }

  //
  // Instance members
  //

  /**
   * @returns {?FabricRecord} The model method `get need`: what is needed next,
   * or `null` (`void`) for nothing.
   */
  ['_model_get need']() {
    return FabricLoader.#recordOf(this.#loaderOf().need);
  }

  /**
   * Applies the model method `addModule`: adds a module. If nothing needed it,
   * what it needs is what is needed from then on.
   *
   * @param {BaseFabricValue} name The module's whole name, a `string` value.
   * @param {BaseFabricValue} module The module, a `Program` AST.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none: `path`, what errors are to
   *   call the module until it is loaded.
   * @returns {?FabricRecord} What is needed next, or `null` (`void`) for
   *   nothing.
   */
  _model_addModule(name, module, keywords = null) {
    return FabricLoader.#recordOf(this.#loaderOf().addModule(
      FabricLoader.#stringArg('addModule', 1, name), module,
      FabricLoader.#stringOption('path', keywords)));
  }

  /**
   * Applies the model method `addName`: says what there is of a name.
   *
   * @param {BaseFabricValue} name The whole name, a `string` value.
   * @param {BaseFabricValue} kind What there is, a `symbol` value: `@file`,
   *   `@directory`, or `@plainDirectory`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none: `path`, the path of the
   *   module's file, and `why`, why there is no module, each for a message.
   * @returns {?FabricRecord} What is needed next, or `null` (`void`) for
   *   nothing.
   */
  _model_addName(name, kind, keywords = null) {
    return FabricLoader.#recordOf(this.#loaderOf().addName(
      FabricLoader.#stringArg('addName', 1, name),
      FabricLoader.#kindArg('addName', 2, kind),
      FabricLoader.#stringOption('path', keywords),
      FabricLoader.#stringOption('why', keywords)));
  }

  /**
   * Applies the model method `addProgram`: adds the vat's program.
   *
   * @param {BaseFabricValue} program The program, a `Program` AST.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none: `path`, what errors are to
   *   call the program until it is loaded.
   * @returns {?FabricRecord} What is needed next, or `null` (`void`) for
   *   nothing.
   */
  _model_addProgram(program, keywords = null) {
    return FabricLoader.#recordOf(this.#loaderOf().addProgram(
      program, FabricLoader.#stringOption('path', keywords)));
  }

  /**
   * Applies the model method `fail`: says that there is nothing which can be
   * used of the name which is needed. That is always an error, of what needs
   * it.
   *
   * @param {BaseFabricValue} name The whole name, a `string` value.
   * @param {BaseFabricValue} why Why, a `string` value: the end of a sentence,
   *   with its period.
   * @returns {null} Never returns.
   */
  _model_fail(name, why) {
    this.#loaderOf().fail(
      FabricLoader.#stringArg('fail', 1, name),
      FabricLoader.#filled(FabricLoader.#stringArg('fail', 2, why), () =>
        FlanRuntimeError.methodArgValue('fail', 2, ...FabricLoader.#EMPTY)));

    return null;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Loader';

  /** @type {FabricClass} The class of these objects, `Loader`. */
  static CLASS = FabricClass.define('Loader');

  /**
   * @type {readonly [string, string]} What a string which must not be empty
   * must be, and what it is, in a message.
   */
  static #EMPTY = Object.freeze(['a `String` which is not empty', '`""`']);

  /** @type {ReadonlyArray<string>} The kinds of thing a name may be of. */
  static #KINDS = Object.freeze(['file', 'directory', 'plainDirectory']);

  /**
   * Checks that a string is not empty.
   *
   * @param {string} value The string.
   * @param {() => FlanRuntimeError} errorOf Function which makes the error if
   *   it is.
   * @returns {string} `value`.
   */
  static #filled(value, errorOf) {
    if (value === '') {
      throw errorOf();
    }

    return value;
  }

  /**
   * Gets the kind which an argument is.
   *
   * @param {string} method The method's name.
   * @param {number} index Which argument it is, from `1`.
   * @param {BaseFabricValue} value The argument.
   * @returns {NameKind} The kind.
   * @throws {FlanRuntimeError} Thrown if it is not one.
   */
  static #kindArg(method, index, value) {
    if (!(value instanceof FabricSymbol)) {
      throw FlanRuntimeError.methodArgClass(
        method, index, 'Symbol', value.className);
    } else if (!FabricLoader.#KINDS.includes(value.string)) {
      throw FlanRuntimeError.methodArgValue(method, index,
        '`@file`, `@directory`, or `@plainDirectory`',
        `\`@${value.string}\``);
    }

    return /** @type {NameKind} */ (value.string);
  }

  /**
   * Makes the record of what is needed next.
   *
   * @param {?CodeNeed} need What is, or `null` for nothing.
   * @returns {?FabricRecord} The record, or `null` for nothing.
   */
  static #recordOf(need) {
    return (need === null)
      ? null
      : new FabricRecord([
        ['name', new FabricString(need.name)],
        ['what', new FabricSymbol(need.what)]
      ]);
  }

  /**
   * Gets the string which an argument is.
   *
   * @param {string} method The method's name.
   * @param {number} index Which argument it is, from `1`.
   * @param {BaseFabricValue} value The argument.
   * @returns {string} The string.
   * @throws {FlanRuntimeError} Thrown if it is not one.
   */
  static #stringArg(method, index, value) {
    if (!(value instanceof FabricString)) {
      throw FlanRuntimeError.methodArgClass(
        method, index, 'String', value.className);
    }

    return value.text;
  }

  /**
   * Gets the string which a keyword argument is, which must not be empty.
   *
   * @param {string} key The keyword.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?string} The string, or `null` without the keyword.
   * @throws {FlanRuntimeError} Thrown if it is not one.
   */
  static #stringOption(key, keywords) {
    const value = keywords?.get(key) ?? null;

    if (value === null) {
      return null;
    } else if (!(value instanceof FabricString)) {
      throw FlanRuntimeError.optionClass(
        key, ['String'], value.className, 'keyword');
    }

    return FabricLoader.#filled(value.text, () =>
      FlanRuntimeError.optionWrongValue(
        key, ...FabricLoader.#EMPTY, 'keyword'));
  }

  static {
    this._prot_keywordArgs('addModule', ['path']);
    this._prot_keywordArgs('addName', ['path', 'why']);
    this._prot_keywordArgs('addProgram', ['path']);
    Object.freeze(this);
  }
}
