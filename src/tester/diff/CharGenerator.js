import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `char`s: by a string, with each kind of character and of escape,
 * and by a number, in every literal form, at the ends of the range and around
 * the surrogates; with spacing and comments inside; and the malformed forms
 * beside them.
 */
export class CharGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('chars',
      '`char`s by strings and by numbers, of every kind of character, with '
      + 'every escape and form of a number');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];

    for (const text of [
      '"a"', '" "', '"\\""', '"\\\\"', '"\\n"', '"\\t"', '"\\r"', '"\\e"',
      '"\t"', '"\\u{0}"', '"\\u{7f}"', '"\\u{80}"', '"\\u{9f}"', '"\u00e9"',
      '"\u5b57"', '"\u{1f600}"', '"\\u{301}"', '"\\u{200d}"', '"\\u{d800}"',
      '"\\u{dbff}"', '"\\u{dc00}"', '"\\u{dfff}"', '"\\u{ffff}"',
      '"\\u{fffe}"', '"\\u{10ffff}"', '"\\u{0010ffff}"', '"\'"', '")"',
      '"""\n  a\n  -"""', '"""\n\n"""',
      '@a', '@_', '@"a"', '@"\\n"', '@")"', '@"\u{1f600}"', '@"\\u{de00}"',
      '0', '-0', '+97', '97', '0x61', '0X6_1', '0b110_0001', '1_000',
      '0xd7ff', '0xd800', '0xdfff', '0xe000', '0xffff', '0x10000', '1114111'
    ]) {
      result.push(this._prot_item('char', `#char(${text})`));
    }

    for (const text of [
      '#char ( "a" )', '#char/* c */( // c\n  97 /* c */ // c\n)'
    ]) {
      result.push(this._prot_item('char', text));
    }

    result.push(this._prot_item('array',
      '[#char("a"), #char("\\u{d83d}"), {a: #char("\\u{de00}")}]'));
    result.push(this._prot_item('pickle', '#T@1(#char("a"))'));
    result.push(this._prot_item('message', '#.m(#char("a"), k: #char(0))'));

    for (const text of [
      '#char', '#char()', '#char["a"]', '#char{a: 1}', '#char "a"',
      '#char("")', '#char("ab")', '#char("\\u{d83d, de00}")',
      '#char("e\\u{301}")', '#char(-1)', '#char(1114112)',
      '#char(0x1_0000_0000_0000_0000)', '#char(1.0)', '#char(nan)',
      '#char(007)', '#char(@ab)', '#char(@"")', '#char(@)', '#char(a)',
      '#char(true)', '#char([97])', '#char(#char("a"))', '#char(("a"))',
      '#char("a", "b")', '#char("a" 1)', '#char(a: 1)', '#char("a"',
      '#char(\'a\')', '# char("a")', '#Char("a")', '#chars("a")',
      '{#char("a"): 1}', '@#char("a")'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const most  = random.pick([0x7f, 0xff, 0xffff, 0x10ffff]);
    const value = random.inRange(0, most);
    const hex   = value.toString(16);
    const text  = random.pick([
      String(value), `0x${hex}`, `0b${value.toString(2)}`, `"\\u{${hex}}"`,
      `@"\\u{${hex}}"`
    ]);

    return this._prot_item('char', `#char(${text})`);
  }
}
