import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of the scalars that have no other generator: `null`,
 * `undefined`, the booleans, and symbols, unquoted and quoted, with `_` in
 * their names, at the limits of an identifier's length and of a name's
 * components; words that begin with `_`; and values written with the `fval1:`
 * prefix.
 */
export class ScalarGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('scalars',
      '`null`, `undefined`, the booleans, symbols at their limits, and the '
      + '`fval1:` prefix');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const name = (n) => 'a'.repeat(n);
    const path = (n) => Array.from({ length: n }, (_unused, i) => `p${i}`)
      .join('.');

    return [
      this._prot_item('null', 'null'),
      this._prot_item('undefined', 'undefined'),
      this._prot_item('boolean', 'true'),
      this._prot_item('boolean', 'false'),
      this._prot_item('symbol', '@a'),
      this._prot_item('symbol', '@a.b'),
      this._prot_item('symbol', '@Tag@1'),
      this._prot_item('symbol', '@com.example.Thing@2'),
      this._prot_item('symbol', '@"quoted name"'),
      this._prot_item('symbol', '@""'),
      this._prot_item('symbol', '@"null"'),
      this._prot_item('symbol', '@"\\u{d800}"'),
      this._prot_item('symbol', `@${name(100)}`),
      this._prot_item('error', `@${name(101)}`),
      this._prot_item('symbol', `@${path(10)}`),
      this._prot_item('error', `@${path(11)}`),
      this._prot_item('symbol', `@${path(10)}@4294967295`),
      this._prot_item('symbol', '@a_b'),
      this._prot_item('symbol', '@_'),
      this._prot_item('symbol', '@_x.y_@1'),
      this._prot_item('symbol', '@"a_b"'),
      this._prot_item('symbol', '@"1_"'),
      this._prot_item('symbol', `@${'_'.repeat(100)}`),
      this._prot_item('error', `@${'_'.repeat(101)}`),
      this._prot_item('error', '@1_'),
      this._prot_item('error', '_1'),
      this._prot_item('error', '_'),
      this._prot_item('error', 'true_'),
      this._prot_item('int', 'fval1:1'),
      this._prot_item('null', 'fval1: null'),
      this._prot_item('any', 'fval1:1 fval1:[2] 3')
    ];
  }

  /** @override */
  _impl_seeded(random) {
    const parts = random.inRange(1, 4);
    const names = Array.from({ length: parts },
      () => random.pick(['a', 'b', 'Tag', 'x9', 'zZ', '_', 'a_'])
        + random.digits(2));
    const tail  = random.chance(0.5) ? `@${random.inRange(1, 99)}` : '';

    return this._prot_item('symbol', `@${names.join('.')}${tail}`);
  }
}
