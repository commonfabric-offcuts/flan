/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * The values which the diff tool's generators of programs write in them, each
 * as the text of an expression, by the name of its class. Runtime-neutral.
 */
export class ProgramValues {
  //
  // Static members
  //

  /** @type {Readonly<Record<string, ReadonlyArray<string>>>} The values. */
  static BY_CLASS = Object.freeze({
    Array:    ['[]', '[1, 2]', '[hole, 3]', '[[1], "a"]', '[1, 2, 1, 2, 3]'],
    Blob:     ['#0x[01 ff]', '#0x[]', '#0x[01 02 01 02]'],
    Boolean:  ['true', 'false'],
    Char:     ['#char("a")', '#char(0x1f600)', '#char("\\u{d83d}")', '#char(0)'],
    Class:    ['Int', 'String', 'Function'],
    Float:    ['1.5', '-0.0', 'nan', 'infinity', '0.1', '1e300'],
    Int:      ['0', '1', '-2', '7', '2 ** 70', '-(2 ** 63)', '0x7f'],
    Message:  ['#.m(1)', '#.go()', '#.send(1, to: @x)'],
    Null:     ['null'],
    Pickle:   ['#"T"(1)', '#a@1 [1]', '#My.Tag@1 { k: 2 }'],
    Record:   ['{}', '{ a: 1 }', '{ "x y": [2], b: @c }'],
    String:   ['""', '"s"', '"a\u{1f600}b"', '"x y"', '"\\u{d800}"', '"a,b,,c"'],
    Symbol:   ['@a', '@"x y"', '@b.c@1']
  });

  /** @type {ReadonlyArray<string>} The classes' names. */
  static CLASS_NAMES = Object.freeze(Object.keys(ProgramValues.BY_CLASS));

  /**
   * @type {ReadonlyArray<string>} Every value, and some which are not of any
   * class above.
   */
  static ALL = Object.freeze([
    ...Object.values(ProgramValues.BY_CLASS).flat(),
    'stdout', 'intrinsics', 'undefined'
  ]);

  /**
   * Picks a value, of a class if it is given, most of the time.
   *
   * @param {GeneratorRandom} random The source.
   * @param {?string} [className] The class's name.
   * @returns {string} The value.
   */
  static pick(random, className = null) {
    const ofClass = (className === null)
      ? undefined
      : ProgramValues.BY_CLASS[className];

    return ((ofClass !== undefined) && random.chance(0.8))
      ? random.pick(ofClass)
      : random.pick(ProgramValues.ALL);
  }

  static {
    Object.freeze(this);
  }
}
