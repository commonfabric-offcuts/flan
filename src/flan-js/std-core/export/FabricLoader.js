import {
  FabricBoolean, FabricClass, FabricObject, FabricRecord, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */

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
 *     name: string, ast: BaseFabricValue, path: ?string, isPublic: boolean
 *   ) => ?CodeNeed,
 *   addName: (
 *     name: string, kind: NameKind, path: ?string, why: ?string
 *   ) => ?CodeNeed,
 *   addProgram: (program: BaseFabricValue, path: ?string) => ?CodeNeed,
 *   fail: (name: string, why: string) => void,
 *   needNext: ?CodeNeed
 * }} CodeLoader
 * The host side of a loader. Each method of a loader calls the one here of the
 * same name, and so does its getter `needNext`.
 */

/**
 * @typedef {{
 *   exportsOf: (
 *     name: string, allowPrivate: boolean, callerIotas: IotaFactory
 *   ) => BaseFabricValue,
 *   loader: () => CodeLoader
 * }} LoaderVat
 * The host side of the vat which a loader is of. `exportsOf()` gives the record
 * of what a module exports, as a value of the vat whose `iota`s `callerIotas`
 * makes; and `loader()` gives what adds code, or throws if the vat has ended.
 */

/**
 * What adds code to a vat, as a value (see the manual's page on `vats`): its
 * program, and modules, each as an AST, a piece at a time. Each method gives
 * what is needed next. And it gives what the modules export. The vat's
 * controller gets it from the `Vat`, by `.loader`, and it crosses into any
 * other vat, the one which it is of included, as another over the same host
 * side.
 */
export class FabricLoader extends FabricObject {
  /**
   * @type {IotaFactory} The maker of the `iota`s of the vat holding this
   * object, which tells that vat from the one that this is the loader of.
   */
  #iotaFactory;

  /** @type {LoaderVat} The host side of the vat. */
  #vat;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The object's `iota`, from the vat holding it.
   * @param {IotaFactory} iotaFactory The maker of the `iota`s of the vat
   *   holding this object.
   * @param {LoaderVat} vat The host side of the vat which it is the loader of.
   */
  constructor(iota, iotaFactory, vat) {
    super(iota);

    if (typeof iotaFactory?.makeIota !== 'function') {
      throw FlanArgError.mustBe('iotaFactory', 'IotaFactory');
    } else if ((typeof vat?.exportsOf !== 'function')
        || (typeof vat?.loader !== 'function')) {
      throw FlanArgError.mustBe('vat', 'LoaderVat');
    }

    this.#iotaFactory = iotaFactory;
    this.#vat         = vat;
  }

  //
  // Instance members
  //

  /**
   * @returns {LoaderVat} The host side of the vat which this is the loader of,
   * which one made again in another vat is over too.
   */
  get vat() {
    return this.#vat;
  }

  /**
   * @returns {?FabricRecord} The model method `get needNext`: what is needed
   * next, or `null` (`void`) for nothing.
   */
  ['_model_get needNext']() {
    return FabricLoader.#recordOf(this.#vat.loader().needNext);
  }

  /**
   * Applies the model method `addModule`: adds a module. If nothing needed it,
   * what it needs is what is needed from then on.
   *
   * @param {BaseFabricValue} name The module's whole name, a `string` value.
   * @param {BaseFabricValue} module The module, a `Program` AST.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none: `path`, what errors are to
   *   call the module until it is loaded; and `scope`, a `symbol`, `@public`
   *   for a module which is public as if what it is directly in had exported
   *   it, or `@module` (the default) for one which is so only if that does.
   * @returns {?FabricRecord} What is needed next, or `null` (`void`) for
   *   nothing.
   */
  _model_addModule(name, module, keywords = null) {
    return FabricLoader.#recordOf(this.#vat.loader().addModule(
      FabricLoader.#stringArg('addModule', 1, name), module,
      FabricLoader.#stringOption('path', keywords),
      FabricLoader.#isPublic(keywords)));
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
    return FabricLoader.#recordOf(this.#vat.loader().addName(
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
    return FabricLoader.#recordOf(this.#vat.loader().addProgram(
      program, FabricLoader.#stringOption('path', keywords)));
  }

  /**
   * Applies the model method `exportsOf`: gets what a module exports.
   *
   * @param {BaseFabricValue} name The module's whole name, a `string` value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none: `allowPrivate`, a `boolean`,
   *   whether the module may be private.
   * @returns {BaseFabricValue} The record of its exports.
   */
  _model_exportsOf(name, keywords = null) {
    // As for the other methods, once the vat has ended, that is the error,
    // whatever the arguments are.
    this.#vat.loader();

    const key          = 'allowPrivate';
    const allowPrivate = keywords?.get(key) ?? FabricBoolean.FALSE;
    const whole        = FabricLoader.#stringArg('exportsOf', 1, name);

    if (!(allowPrivate instanceof FabricBoolean)) {
      throw FlanRuntimeError.optionClass(
        key, ['Boolean'], allowPrivate.className, 'keyword');
    }

    return this.#vat.exportsOf(
      whole, (allowPrivate === FabricBoolean.TRUE), this.#iotaFactory);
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
    this.#vat.loader().fail(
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

  /** @type {ReadonlyArray<string>} The scopes a module may be given with. */
  static #SCOPES = Object.freeze(['public', 'module']);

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
   * Gets whether a module is given as public, by the keyword argument `scope`.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {boolean} Whether it is.
   * @throws {FlanRuntimeError} Thrown if it is not one of the scopes.
   */
  static #isPublic(keywords) {
    const key   = 'scope';
    const value = keywords?.get(key) ?? null;

    if (value === null) {
      return false;
    } else if (!(value instanceof FabricSymbol)) {
      throw FlanRuntimeError.optionClass(
        key, ['Symbol'], value.className, 'keyword');
    } else if (!FabricLoader.#SCOPES.includes(value.string)) {
      throw FlanRuntimeError.optionWrongValue(key, '`@public` or `@module`',
        `\`@${IdentifierUtil.nameTextOf(value.string)}\``, 'keyword');
    }

    return value.string === 'public';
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
        `\`@${IdentifierUtil.nameTextOf(value.string)}\``);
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
    this._prot_keywordArgs('addModule', ['path', 'scope']);
    this._prot_keywordArgs('addName', ['path', 'why']);
    this._prot_keywordArgs('addProgram', ['path']);
    this._prot_keywordArgs('exportsOf', ['allowPrivate']);
    Object.freeze(this);
  }
}
