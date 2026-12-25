import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `quant`s: under each standard quant unit with `int` values at
 * the edges and with `float`s, under other units (versioned, with a prefix,
 * in another case), with every literal form of a number and spacing and
 * comments inside, and the malformed forms beside them. Under an FVJ1 tag
 * of a standard unit, the pickle beside the `quant`.
 */
export class QuantGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('quants',
      '`quant`s of the standard units with `int`s and `float`s, of other '
      + 'units, in every number form, and pickles under the standard '
      + 'units\' FVJ1 tags');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];
    const units  = ['epochNsec', 'epochDay', 'durationNsec', 'durationDay'];

    for (const unit of units) {
      for (const value of [
        '0', '-1', '1700000000000000000', String(2n ** 64n),
        String(-(2n ** 200n)), '7.0', '-0.0', 'nan', '-infinity', '1.5e300'
      ]) {
        result.push(this._prot_item('quant', `#quant(${unit}: ${value})`));
      }

      const tag = `${unit[0].toUpperCase()}${unit.slice(1)}@1`;

      for (const payload of ['0', '-1', '"x"', '1.5', '[1]']) {
        result.push(this._prot_item('pickle', `#${tag}(${payload})`));
      }
    }

    for (const text of [
      '#quant(epochDay@1: 7)', '#quant(EpochDay: 7)', '#quant(epochday: 7)',
      '#quant(meter: 1.5)', '#quant(x: 1)', '#quant(com.example.Furlong@2: 3)',
      '#quant(quant: 0)', '#quant ( epochDay : 0x2a )',
      '#quant/* c */( // c\n  x /* c */ : /* c */ -1_000 // c\n)',
      '#quant(x: +7)', '#quant(x: -0b101)', '#quant(x: 0.50)',
      '#quant(x: +infinity)', '#quant(x: 1E3)', '#quant(x: 5e-324)',
      '#quant(si.meter_x@1: 1)', '#quant(_: 1_000)'
    ]) {
      result.push(this._prot_item('quant', text));
    }

    result.push(this._prot_item('array',
      '[#quant(x: 1), #quant(x: 1.0), {a: #quant(epochDay: 7)}]'));
    result.push(this._prot_item('pickle', '#T@1(#quant(epochNsec: 1))'));

    for (const text of [
      '#quant', '#quant(1)', '#quant[x: 1]', '#quant{x: 1}', '#quant()',
      '#quant(x)', '#quant(x:)', '#quant(x: 1 2)', '#quant(x: 1, 2)',
      '#quant(: 1)', '#quant(x: "1")', '#quant(x: true)', '#quant(x: (1))',
      '#quant((x): 1)', '#quant("x": 1)', '#quant(a.b: 1)',
      '#quant(x@0: 1)', '#quant(x: 007)', '#quant(x: 1e400)',
      '#quant(x: -nan)', '# quant(x: 1)', '#Quant(x: 1)',
      '#quant(x: 1'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const unit = random.pick([
      'epochNsec', 'epochDay', 'durationNsec', 'durationDay', 'x', 'org.x.u@3',
      'x_u'
    ]);
    const sign = random.pick(['', '-']);
    const text = random.chance(0.5)
      ? `${sign}${random.digits(random.inRange(1, 30))}`
      : `${sign}${random.digits(random.inRange(1, 10))}.${random.digits(3)}`;

    return this._prot_item('quant', `#quant(${unit}: ${text})`);
  }
}
