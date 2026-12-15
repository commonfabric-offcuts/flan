import {
  BaseFabricValue, FabricClass, FabricObject, FabricString
} from '@this/data-model';
import { PrintFormat, ValuePrinter } from '@this/std-print';

import { FabricDataFormat } from '#x/FabricDataFormat';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * The capability which shows objects' state (see the manual's page on
 * `debugger`): an `object` of class `Debugger`, the one a host grants as
 * `debugger`, which renders a value in the `debug` form as
 * `core:dataFormats`' `debug` does, but an object of a class a program
 * defines with its state after it, a record of its instance variables
 * (`#object(Point) { x: 3, y: 4 }`): as a string (`inspect`), or written to
 * an output stream (`inspectTo`). Showing state is a powerful capability,
 * so this is an object a vat is granted, not a data format value (those are
 * data, which anyone could make). It crosses into another vat by being made
 * again there, so it renders that vat's own objects.
 */
export class FabricDebugger extends FabricObject {
  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * Applies the model method `inspect`: renders a value in the `debug`
   * form, showing the state of an object of a class a program defines, as
   * a string, plain (with no style) and with no newline after it, with the
   * print options given as keyword arguments (those of `inspectTo` which
   * concern plain text).
   *
   * @param {BaseFabricValue} value The value.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {FabricString} The text.
   */
  _model_inspect(value, keywords = null) {
    BaseFabricValue.mustBeValue(value);

    const format =
      FabricDataFormat.printFormatOf(PrintFormat.DEBUG, keywords).withState();

    return new FabricString(new ValuePrinter(format).textOf(value));
  }

  /**
   * Applies the model method `inspectTo`: writes a value to an output stream
   * in the `debug` form, showing the state of an object of a class a
   * program defines, followed by a newline, with the print options given as
   * keyword arguments (those of `debug`'s `write`).
   *
   * @param {BaseFabricValue} value The value.
   * @param {BaseFabricValue} stream The stream, an `OutputStream`.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments (see `_prot_keywordArgs()`), or `null` for none.
   * @returns {null} `void`.
   */
  _model_inspectTo(value, stream, keywords = null) {
    const output = FabricDataFormat.outputStreamArg('inspectTo', 2, stream);

    BaseFabricValue.mustBeValue(value);

    output.writeValue(value,
      FabricDataFormat.printFormatOf(PrintFormat.DEBUG, keywords).withState());

    return null;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Debugger';

  /** @type {FabricClass} The class of these objects, `Debugger`. */
  static CLASS = FabricClass.define('Debugger', -76n);

  /** @type {string} The name a host grants the object under. */
  static NAME = 'debugger';

  /** @type {bigint} The sequence number of the object's `iota`. */
  static SEQUENCE = -78n;

  static {
    this._prot_keywordArgs('inspect', ['layout', 'indent', 'width']);
    this._prot_keywordArgs('inspectTo',
      ['layout', 'indent', 'prefixed', 'incrementalWrites', 'palette',
        'width']);
    Object.freeze(this);
  }
}
