import {
  BaseFabricValue, FabricArray, FabricRecord, FabricString
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { BuiltIns } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';

import { ImportSources } from '#x/ImportSources';

/** @typedef {import('@this/std-core').ByteSource} ByteSource */
/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/** @typedef {import('@this/std-core').PrintSink} PrintSink */
/** @typedef {import('@this/std-core').TerminalFacility} TerminalFacility */
/** @typedef {import('@this/std-core').VatFacility} VatFacility */

/**
 * @typedef {{ stdout?: ?PrintSink, stderr?: ?PrintSink, stdin?: ?ByteSource,
 * fileSystem?: ?FileOpener, vats?: ?VatFacility, exit?: boolean,
 * terminal?: ?TerminalFacility,
 * args?: Array<BaseFabricValue>, argv?: Array<string>,
 * env?: object|Map<string, string>, intrinsics?: FabricIntrinsics }}
 * TypeStandardOptions What {@link StandardImports.of} is given, each
 * optional.
 */

/**
 * The standard import resolution a host hands a vat (see `Vat`): the
 * `core:` sources, and `cap:` holding the host's capabilities, made from
 * the host's facilities. `fvi` and `flan` both make theirs here, and an
 * embedder can too. What a resolution holds depends on no vat; the vat adds
 * to `cap:` what mints identities from its own sequence (`fileSystem`
 * around the file opener given here, and `vats` around the vat maker given
 * here).
 */
export class StandardImports {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The import source of a vat's capabilities. */
  static CAP_SOURCE = 'cap:';

  /**
   * Makes a standard import resolution. Its `cap:` holds the host-made
   * built-in objects (`@this/std-builtins`' `BuiltIns.makeHostObjects()`)
   * the host has, and `args`, `argv`, and `env`, each if it is given.
   *
   * @param {object} [options] What the host supplies: `stdout`, `stderr`,
   *   `stdin`, `exit`, and `terminal`, as `BuiltIns.makeHostObjects()`
   *   takes them; `fileSystem`, the file opener a vat's file system opens
   *   files with (see `FabricFileSystem`), or `null` (the default) for no
   *   file system; `vats`, the vat maker a vat's `vats` makes vats with
   *   (such as `VatMaker.STANDARD`; see `FabricVats`), or `null` (the
   *   default) for no `vats`; `args`, the arguments handed to the
   *   evaluation, an array of values; `argv`, the invocation's raw
   *   arguments, an array of strings, the program first; `env`, the
   *   environment variables, a plain object (such as Node's `process.env`)
   *   or a `Map`, of which only
   *   string values are taken; each of those three absent (the default) for
   *   none, in which case `cap:` lacks the name; and `intrinsics`, what a
   *   program's `Intrinsics` nodes and its universal prelude's `intrinsics`
   *   are bound to, a vat's own copy of them in a vat
   *   (`FabricIntrinsics.STANDARD` by default).
   * @returns {ImportSources} The resolution.
   */
  static of(options = {}) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const {
      fileSystem = null, vats = null, args, argv, env,
      intrinsics = FabricIntrinsics.STANDARD,
      ...hostOptions
    } = /** @type {TypeStandardOptions} */ (options);
    const entries = [...BuiltIns.makeHostObjects(hostOptions)];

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
      .with(StandardImports.CAP_SOURCE, new FabricRecord(entries))
      .withIntrinsics(intrinsics)
      .withFileOpener(fileSystem)
      .withVatMaker(vats);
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

      builder.addElement(new FabricString(arg));
    }

    return builder.build();
  }

  /**
   * Makes `env`: a record of strings.
   *
   * @param {*} env The environment variables, name to value, as a plain
   *   object or a `Map`. Only string values are taken.
   * @returns {FabricRecord} The record.
   */
  static #envOf(env) {
    if ((env === null) || (typeof env !== 'object')) {
      throw FlanArgError.mustBeOneOf('options.env', ['object', 'Map']);
    }

    const entries = (env instanceof Map)
      ? [...env.entries()]
      : Object.entries(env);

    return new FabricRecord(
      entries
        .filter(([key_unused, value]) => typeof value === 'string')
        .map(([key, value]) => [key, new FabricString(value)]));
  }

  static {
    Object.freeze(this);
  }
}
