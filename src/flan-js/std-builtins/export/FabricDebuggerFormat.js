import { BaseFabricValue, FabricClass } from '@this/data-model';
import { PrintFormat } from '@this/std-print';

import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricObject} FabricObject */

/**
 * The data format of a `debugger` (see the manual's page on `debugger`),
 * which its getter `format` gives: an `object` of class `DebuggerFormat`
 * whose `write` writes a value in the `debug` form as `core:dataFormats`'
 * `debug` does, but showing the state of an object of a class a program
 * defines, as `debugger`'s `inspectTo` does. It has a data format's `write`
 * and nothing more (no `reader`, `readToEnd`, or `parse`, as `debug` has
 * none), so that it stands where a data format does, as a host writes its
 * results with it. Being a capability, it is of its own vat, not one which
 * every vat shares, as the formats of `core:dataFormats` are: it crosses into
 * another vat by being made again there, as the format of its `debugger` made
 * again (see `VatSides`).
 */
export class FabricDebuggerFormat extends FabricDataFormat {
  /** @type {FabricObject} The `debugger` this is the format of. */
  #debugger;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The `iota`.
   * @param {FabricObject} debuggerObj The `debugger` this is the format of.
   */
  constructor(iota, debuggerObj) {
    super(iota);

    this.#debugger = debuggerObj;
  }

  //
  // Instance members
  //

  /** @returns {FabricObject} The `debugger` this is the format of. */
  get debugger() {
    return this.#debugger;
  }

  /**
   * Applies the model method `write`: writes a value to an output stream in
   * the `debug` form, showing the state of an object of a class a program
   * defines, followed by a newline, with the print options given as keyword
   * arguments (those of `debug`'s `write`).
   *
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {BaseFabricValue} value The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {null} `void`.
   */
  _model_write(stream, value, keywords = null) {
    return FabricDebuggerFormat.writeWithStateTo(
      'write', 1, stream, value, keywords);
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'DebuggerFormat';

  /** @type {FabricClass} The class of these objects, `DebuggerFormat`. */
  static CLASS = FabricClass.define(
    'DebuggerFormat', FabricDataFormat.CLASS);

  /** @type {string} The name of the `iota` of the host's one. */
  static NAME = 'debuggerFormat';

  /**
   * @type {ReadonlyArray<string>} The keyword arguments of `write`: those of
   * `debug`'s.
   */
  static KEYWORDS = Object.freeze(['layout', 'indent', 'prefixed',
    'incrementalWrites', 'palette', 'width', ...PrintFormat.LIMIT_KEYS]);

  /**
   * Writes a value to an output stream in the `debug` form, showing the
   * state of an object of a class a program defines, followed by a
   * newline, as this class's `write` and `debugger`'s `inspectTo` do.
   *
   * @param {string} method The name of the method, for errors.
   * @param {number} index Which of its arguments the stream is (1-based),
   *   for errors.
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {BaseFabricValue} value The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {null} `void`.
   */
  static writeWithStateTo(method, index, stream, value, keywords) {
    const output = FabricDataFormat.outputStreamArg(method, index, stream);

    BaseFabricValue.mustBeValue(value);

    output.writeValue(value,
      FabricDataFormat.printFormatOf(PrintFormat.DEBUG, keywords).withState());

    return null;
  }

  static {
    this._prot_keywordArgs('write', FabricDebuggerFormat.KEYWORDS);
    Object.freeze(this);
  }
}
