import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `float`s at their edges: the zeros, the subnormals, the ends
 * of a double's range, the powers of ten around which a writer switches
 * between plain and exponent notation, `nan` and the infinities, the
 * literal forms, and the out-of-range and malformed forms beside them.
 */
export class FloatGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('floats',
      '`float`s: the zeros, subnormals, the ends of the range, values near '
      + 'the exponent switch, `nan`, and the infinities');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];

    for (const text of [
      '0.0', '-0.0', '+0.0', '0.5', '5.0', '-0.5', '1e0', '1E5',
      '1.0e5', '1e+5', '1e-5', '5e-324', '-5e-324', '1e-320',
      '2.225073858507201e-308', '2.2250738585072014e-308',
      '1.7976931348623157e308', '-1.7976931348623157e308',
      '9007199254740993.0', '0.1', '0.30000000000000004', '123456789012.5',
      '0.000e-400', '1_0.5', '1.5_0', '1_e5', 'infinity', '+infinity',
      '-infinity', 'nan'
    ]) {
      result.push(this._prot_item('float', text));
    }

    for (let e = -10; e <= 25; e++) {
      result.push(this._prot_item('float', `1e${e}`));
      result.push(this._prot_item('float', `-1.5e${e}`));
      result.push(this._prot_item('float', `9.999999999999999e${e}`));
    }

    for (const text of [
      '1e400', '-1e309', '1.7976931348623159e308', '1e-400', '1e', '1e+',
      '.', '01.0', '00.5', '-nan', '+nan', 'Infinity', 'NaN', '1.5f',
      '_1.5', '1.5_', '.5', '5.', '-.5', '1.e5', '1_.5', '1._5'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    // Any double from its bits, written so that it reads as a float.
    const view = new DataView(random.bytes(8).buffer);
    const x    = view.getFloat64(0);
    let   text;

    if (Number.isNaN(x)) {
      text = 'nan';
    } else if (!Number.isFinite(x)) {
      text = (x < 0) ? '-infinity' : 'infinity';
    } else {
      text = Object.is(x, -0) ? '-0.0' : String(x);

      if (!/[.e]/.test(text)) {
        text += '.0';
      }
    }

    return this._prot_item('float', text);
  }
}
