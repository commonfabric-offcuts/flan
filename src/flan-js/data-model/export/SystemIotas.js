import { FabricIota } from '#x/FabricIota';

/**
 * @typedef {{ makeIota: (name?: ?string) => FabricIota }} IotaMaker
 * What makes the `iota`s of objects, each with a name or without one: a vat's
 * `IotaFactory`, or one of those which {@link SystemIotas} gives.
 */

/**
 * The `iota`s which are numbered outside every vat's sequence, per the manual's
 * page on `iota` ("Sequence numbers"): those of the system's own things, each
 * of which has a unique name, and a number below `0` which follows from the
 * place of that name in the order of them all, {@link SystemIotas.NAMES}. So
 * the numbers depend neither on the order in which the implementation's code
 * loads nor on what a program imports.
 *
 * The names are listed here, and not gathered from what defines the things, so
 * that a thing's number is known as it is made. A unit test checks the list
 * against what the `core:` sources export.
 *
 * There are two kinds of thing with such a name:
 *
 * * What every vat shares, being one object for them all: the built-in classes
 *   and their metaclasses, the built-in `core:` functions, the data formats,
 *   and `core:intrinsics`' standard set. Its `iota` is shared too (see
 *   {@link SystemIotas.sharedIota}, {@link SystemIotas.sharedExport}, and
 *   `FabricIota#isShared`).
 * * What each vat has one of its own of: a function which a `core:` source
 *   written in Flan exports, and what a top-level program's vat has for
 *   running it. Its `iota` is its vat's own, with the number which its
 *   counterpart in any other vat has (see {@link SystemIotas.makerOf}).
 *
 * And there are the objects which no program can reach, such as the function
 * which a method of an object is, or what a desugaring makes for itself. An
 * object has an `iota`, so these have ones made by
 * {@link SystemIotas.INTERNAL}, whose number means nothing, and which take
 * none from a vat's sequence.
 */
export class SystemIotas {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The names of the built-in classes, which
   * `core:base` exports.
   */
  static #CLASS_NAMES = Object.freeze([
    'Any', 'Array', 'Blob', 'Boolean', 'Breaker', 'Char', 'Class',
    'DataFormat', 'DebugFormat', 'Debugger', 'DebuggerFormat', 'Error',
    'FileSystem', 'FlanCodeFormat', 'Float', 'FormatReader', 'Forwarder',
    'Function', 'Guard', 'Hash', 'InputStream', 'Int', 'Intrinsics', 'Iota',
    'Loader', 'Message', 'Null', 'Object', 'OutputStream', 'Pickle', 'Quant', 'Record',
    'RewindableInputStream', 'StreamMark', 'String', 'StringFormat', 'Symbol',
    'Terminal', 'Undefined', 'Value', 'ValueFormat', 'Vat', 'Vats'
  ]);

  /**
   * @type {ReadonlyArray<string>} The unique names of what the other `core:`
   * sources export which has an `iota`.
   */
  static #OTHER_EXPORTS = Object.freeze([
    'core:dataFormats.debug', 'core:dataFormats.flanCode',
    'core:dataFormats.fval1', 'core:dataFormats.fvj1',
    'core:dataFormats.json', 'core:dataFormats.jsonc',
    'core:dataFormats.string', 'core:errors.locationOf',
    'core:errors.messageOf', 'core:guards.arrayOf', 'core:guards.exact',
    'core:guards.from', 'core:guards.oneOf', 'core:guards.union',
    'core:intrinsics.intrinsics', 'core:options.parse', 'core:tty.modeOf',
    'core:tty.overlayPalette', 'core:tty.resolvePalette'
  ]);

  /**
   * @type {string} The unique name of the emit function of a top-level
   * program in a vat.
   */
  static EMIT = 'vat emit';

  /** @type {string} The unique name of the face of a top-level program. */
  static FACE = 'vat face';

  /**
   * @type {ReadonlyArray<string>} The unique names, in order: by code point,
   * which for these, all ASCII, is the code unit order `sort()` uses.
   */
  static NAMES = Object.freeze([
    ...SystemIotas.#CLASS_NAMES.flatMap((name) => {
      const uniqueName = SystemIotas.classNameOf(name);

      return [uniqueName, SystemIotas.classOf(uniqueName)];
    }),
    ...SystemIotas.#OTHER_EXPORTS,
    SystemIotas.EMIT,
    SystemIotas.FACE,
    SystemIotas.classOf(SystemIotas.FACE),
    SystemIotas.classOf(SystemIotas.classOf(SystemIotas.FACE))
  ].sort());

  /**
   * @type {bigint} The number of an `iota` which no program can reach, lower
   * than any other.
   */
  static #INTERNAL_SEQUENCE = -(1n << 64n);

  /**
   * @type {ReadonlyMap<string, bigint>} The number of each unique name: the
   * last has `-1`.
   */
  static #SEQUENCES = new Map(SystemIotas.NAMES.map(
    (name, i) => [name, BigInt(i - SystemIotas.NAMES.length)]));

  /**
   * @type {IotaMaker} The maker of the `iota`s of objects which no program can
   * reach.
   */
  static INTERNAL = Object.freeze({
    makeIota: (/** @type {?string} */ name = null) =>
      new FabricIota(SystemIotas.#INTERNAL_SEQUENCE, name)
  });

  /**
   * Gets the unique name of a built-in class.
   *
   * @param {string} className The class's name.
   * @returns {string} The unique name.
   */
  static classNameOf(className) {
    return `core:base.${className}`;
  }

  /**
   * Gets the unique name of the class of a thing: of a class, its metaclass.
   *
   * @param {string} uniqueName The thing's unique name.
   * @returns {string} Its class's.
   */
  static classOf(uniqueName) {
    return `${uniqueName}.class`;
  }

  /**
   * Indicates whether an `iota` is one which {@link SystemIotas.INTERNAL} made.
   *
   * @param {FabricIota} iota The `iota`.
   * @returns {boolean} `true` iff it is.
   */
  static isInternal(iota) {
    return iota.sequence === SystemIotas.#INTERNAL_SEQUENCE;
  }

  /**
   * Gets the maker of the `iota` of the thing of a unique name which each vat
   * has its own of. Each `iota` it makes is a new one, with the name's number.
   *
   * @param {string} uniqueName The unique name.
   * @returns {IotaMaker} The maker.
   */
  static makerOf(uniqueName) {
    const sequence = SystemIotas.#sequenceOf(uniqueName);

    return Object.freeze({
      makeIota: (/** @type {?string} */ name = null) =>
        new FabricIota(sequence, name)
    });
  }

  /**
   * Makes the `iota` of what a `core:` source exports and every vat shares,
   * named as it is exported.
   *
   * @param {string} source The source, such as `core:errors`.
   * @param {string} name The name it is exported under.
   * @returns {FabricIota} The `iota`.
   */
  static sharedExport(source, name) {
    return SystemIotas.sharedIota(`${source}.${name}`, name);
  }

  /**
   * Makes the `iota` of a thing which every vat shares.
   *
   * @param {string} uniqueName The thing's unique name.
   * @param {string} name The `iota`'s own name.
   * @returns {FabricIota} The `iota`.
   */
  static sharedIota(uniqueName, name) {
    return new FabricIota(SystemIotas.#sequenceOf(uniqueName), name, true);
  }

  /**
   * Gets the number of a unique name. A name which is not listed, as that of a
   * thing which a unit test defines is not, has the number of an `iota` which
   * no program can reach.
   *
   * @param {string} uniqueName The unique name.
   * @returns {bigint} The number.
   */
  static #sequenceOf(uniqueName) {
    return SystemIotas.#SEQUENCES.get(uniqueName)
      ?? SystemIotas.#INTERNAL_SEQUENCE;
  }

  static {
    Object.freeze(this);
  }
}
