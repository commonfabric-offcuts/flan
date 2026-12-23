import {
  BaseFabricValue, FabricArray, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { BuiltIns } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';
import { FlanText } from '@this/text-syntax';

import { ImportSources } from '#x/ImportSources';

/** @typedef {import('@this/std-core').ByteSource} ByteSource */
/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/** @typedef {import('@this/std-core').PrintSink} PrintSink */
/** @typedef {import('@this/std-core').TerminalFacility} TerminalFacility */
/** @typedef {import('@this/std-core').VatFacility} VatFacility */

/**
 * @typedef {{ stdout?: ?PrintSink, stderr?: ?PrintSink, stdin?: ?ByteSource,
 * fileSystem?: ?FileOpener, vats?: ?VatFacility,
 * terminal?: ?TerminalFacility, debugger?: boolean,
 * args?: Array<BaseFabricValue>, argv?: Array<string>,
 * env?: object|Map<string, string>, intrinsics?: FabricIntrinsics }}
 * TypeStandardOptions What {@link StandardImports.of} is given, each
 * optional.
 */

/**
 * The standard import resolution a host hands a vat (see `Vat`): the
 * `core:` sources, the host's facilities (`stdout`, `stderr`, `stdin`,
 * `fileSystem`, `terminal`, `vats`, and `debugger`), and any data entries in
 * `ImportSources#grant` (`args`, `argv`, and `env`). `fvi` and `flan` both
 * make theirs here, and an embedder can too. What a resolution holds depends
 * on no vat: each vat constructs its own built-in capability objects from
 * those facilities, taking ordinary `iota`s from its own sequence.
 */
export class StandardImports {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Makes a standard import resolution. Its facilities describe the built-in
   * objects each vat will make for itself (`@this/std-builtins`'
   * `BuiltIns.facilitiesOf()`), and its grant holds `args`, `argv`, and `env`,
   * each if given.
   *
   * @param {object} [options] What the host supplies: `stdout`, `stderr`,
   *   `stdin`, `fileSystem`, `terminal`, `vats`, and `debugger`, as
   *   `BuiltIns.facilitiesOf()` takes them; `args`, the arguments handed to
   *   the evaluation, an array of values; `argv`, the invocation's raw
   *   arguments, an array of strings, the program first; `env`, the
   *   environment variables, a plain object (such as Node's `process.env`)
   *   or a `Map`, of which only string values are taken, under names no
   *   longer than a symbol may be (the rest left out); each of those three
   *   absent (the default) for none, in which case the grant lacks the name;
   *   and `intrinsics`, what a program's `Intrinsics` nodes and its universal
   *   prelude's `intrinsics` are bound to, a vat's own copy of them in a vat
   *   (`FabricIntrinsics.STANDARD` by default).
   * @returns {ImportSources} The resolution.
   */
  static of(options = {}) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const {
      args, argv, env,
      intrinsics = FabricIntrinsics.STANDARD,
      ...facilityOptions
    } = /** @type {TypeStandardOptions} */ (options);
    const facilities = BuiltIns.facilitiesOf(facilityOptions);
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries    = [];

    if (args !== undefined) {
      entries.push(['args', StandardImports.#argsOf(args)]);
    }

    if (argv !== undefined) {
      entries.push(['argv', StandardImports.#argvOf(argv)]);
    }

    if (env !== undefined) {
      entries.push(['env', StandardImports.#envOf(env)]);
    }

    return ImportSources.CORE
      .withGrant(new FabricRecord(entries))
      .withIntrinsics(intrinsics)
      .withFacilities(facilities);
  }

  /**
   * Makes `args`: an array of the given values.
   *
   * @param {*} args The values, as a JS array with no holes.
   * @returns {FabricArray} The array.
   */
  static #argsOf(args) {
    if (!Array.isArray(args)) {
      throw FlanArgError.mustBe('options.args', 'Array<FabricValue>');
    }

    // We visit the array by index, and stop at its first hole, which is an
    // error, so that the work is in proportion to the elements however long
    // the array.
    const builder = new FabricArray.Builder();

    for (let i = 0; i < args.length; i++) {
      if (!(i in args)) {
        throw FlanArgError.mustBe('options.args', 'Array<FabricValue>');
      }

      builder.addElement(BaseFabricValue.mustBeValue(args[i]));
    }

    return builder.build();
  }

  /**
   * Makes `argv`: an array of strings.
   *
   * @param {*} argv The raw arguments, as a JS array of strings with no
   *   holes.
   * @returns {FabricArray} The array.
   */
  static #argvOf(argv) {
    if (!Array.isArray(argv)) {
      throw FlanArgError.mustBe('options.argv', 'Array<string>');
    }

    // A hole reads as `undefined`, which is not a string.
    const builder = new FabricArray.Builder();

    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];

      if (typeof arg !== 'string') {
        throw FlanArgError.mustBe('options.argv', 'Array<string>');
      }

      builder.addElement(new FabricString(FlanText.fromUtf16(arg)));
    }

    return builder.build();
  }

  /**
   * Makes `env`: a record of strings.
   *
   * @param {*} env The environment variables, name to value, as a plain
   *   object or a `Map`. Only string values are taken, and only names which
   *   a record key can be: a name longer than a symbol may be is left out.
   * @returns {FabricRecord} The record.
   */
  static #envOf(env) {
    if ((env === null) || (typeof env !== 'object')) {
      throw FlanArgError.mustBeOneOf('options.env', ['object', 'Map']);
    }

    const entries = (env instanceof Map)
      ? [...env.entries()]
      : Object.entries(env);

    // A key which is not a string is left for the record to report.
    return new FabricRecord(
      entries
        .filter(([key, value]) => (typeof value === 'string')
          && ((typeof key !== 'string') || !FabricSymbol.isTooLong(key)))
        .map(([key, value]) =>
          [key, new FabricString(FlanText.fromUtf16(value))]));
  }

  static {
    Object.freeze(this);
  }
}
