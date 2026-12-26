import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs which make text of text, in each way Flan has, and then
 * look at what they made: with the two halves of a surrogate pair often put
 * side by side, which are two code points and never the pair.
 *
 * Every program has a **twin**, by {@link TextGenerator.twinOf}: the same
 * program with another lead surrogate everywhere in place of the trail one. Two
 * lead surrogates make no pair, and the one put in place of the trail one is
 * the same as it in every other way that a program can see: it is after the
 * lead one in order, is before every other character here which that one is
 * before, and is as wide. So the output of a program and that of its twin are
 * the same, but for that substitution, unless something took the two halves for
 * the pair, such as a join by `+` in an implementation whose strings are
 * UTF-16.
 */
export class TextGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('texts',
      'programs which make text of text, with the halves of a surrogate pair '
      + 'side by side');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * A program for each way of making text, with a lead surrogate as the last
   * thing in one part and a trail one as the first in the next.
   *
   * @override
   */
  _impl_fixed() {
    return TextGenerator.#FIXED.map((text) => this.#program(text));
  }

  /** @override */
  _impl_seeded(random) {
    return this.#program(TextGenerator.#text(random, random.inRange(1, 3)));
  }

  /**
   * Makes the item which looks at a text.
   *
   * @param {string} text The expression which makes the text.
   * @returns {CorpusItem} The item.
   */
  #program(text) {
    return this._prot_item('any',
      `${TextGenerator.#MESSAGE_OF}\nconst t = ${text}\n`
        + `=> [${TextGenerator.#LOOKS.join(',\n  ')}]\n`,
      CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {string} The lead surrogate, as an escape has it. */
  static #LEAD = 'd83d';

  /** @type {string} The trail surrogate. */
  static #TRAIL = 'de00';

  /**
   * @type {string} What the twin has in place of {@link #TRAIL}: another lead
   * surrogate, after {@link #LEAD}.
   */
  static #OTHER_LEAD = 'd83e';

  /**
   * @type {ReadonlyArray<string>} The code points texts are made of, as a
   * string literal or a template has them: the two halves, several times over;
   * what might be confused with them, or with a mark between them; and what is
   * measured, ordered, or escaped in a way of its own.
   */
  static #POINTS = Object.freeze([
    `\\u{${TextGenerator.#LEAD}}`, `\\u{${TextGenerator.#LEAD}}`,
    `\\u{${TextGenerator.#LEAD}}`, `\\u{${TextGenerator.#TRAIL}}`,
    `\\u{${TextGenerator.#TRAIL}}`, `\\u{${TextGenerator.#TRAIL}}`,
    `\\u{${TextGenerator.#LEAD}, ${TextGenerator.#TRAIL}}`,
    '\\u{ffff}', '\\u{ffff}', '\u{1f600}', 'a', 'b', ' ', '\\u{e000}',
    '\\u{301}', '\\u{200d}', '\\u{0}', '\\n', '\\e]0;', '\\u{7}', '\\\\', '\\"',
    '\u5b57'
  ]);

  /** @type {ReadonlyArray<string>} See {@link #_impl_fixed}. */
  static #FIXED = Object.freeze([
    '"\\u{d83d, de00}"',
    '"\\u{d83d}\\u{de00}"',
    '"\\u{d83d}\\u{ffff}\\u{de00}"',
    '"\\u{d83d, ffff, ffff, de00}"',
    '"""\n\\u{d83d}\\\n\\u{de00}\n-"""',
    '`\\u{d83d}\\u{de00}`',
    '`\\u{d83d, de00}`',
    '`\\u{d83d}${"\\u{de00}"}`',
    '`${"\\u{d83d}"}\\u{de00}`',
    '`${"\\u{d83d}"}${"\\u{de00}"}`',
    '`${"\\u{d83d}"}${""}${"\\u{de00}"}`',
    '`${"\\u{d83d}"}${"\\u{ffff}"}${"\\u{de00}"}`',
    '`${["\\u{d83d}", "\\u{de00}"], array: { sep: "" }}`',
    '`${["\\u{d83d}", "a"], array: { sep: "\\u{de00}" }}`',
    '`${["a"], array: { sep: "", open: "a\\u{d83d}", close: "" }}`',
    '`${["\\u{de00}"], array: { sep: "", open: "\\u{d83d}" }}`',
    '`${["\\u{d83d}"], array: { sep: "", close: "\\u{de00}" }}`',
    '`${[], array: { sep: "", open: "\\u{d83d}", close: "\\u{de00}" }}`',
    '`${[1, 2], array: { sep: "", map: fn (i, -) =>'
    + ' (i == 0) ? "\\u{d83d}" : "\\u{de00}" }}`',
    '`${"ab\\u{d83d, de00}cd", maxWidth: 3}`',
    '`${"ab\\u{d83d, de00}cd", minWidth: 9}`',
    '[#char("\\u{d83d}"), #char("\\u{de00}")] as String',
    '"\\u{d83d}".append(#char("\\u{de00}"))',
    '"\\u{d83d}".append(#char("\\u{ffff}"), #char("\\u{de00}"))',
    '"a\\u{d83d}".concat("", "\\u{de00}b")',
    '"ab".map(fn (i, -) => (i == 0)'
    + ' ? #char("\\u{d83d}") : #char("\\u{de00}"))',
    '"a\\u{d83d, de00}b"[1..2]',
    '"\\u{d83d}aa\\u{de00}".split("a")[0]',
    '@"\\u{d83d, de00}".string',
    '"\\u{d83d, de00}" as Symbol as String',
    '{ "\\u{d83d, de00}": 1 }.keys()[0].string',
    'dataFormats.fval1.parse("\\"\\u{d83d}\\u{de00}\\"")',
    'dataFormats.fval1.parse("\\"\\\\u{d83d}\\u{de00}\\"")',
    'dataFormats.fval1.parse("\\"\\\\u{d83d}\\\\u{de00}\\"")',
    'dataFormats.json.parse("\\"\\u{d83d}\\u{de00}\\"")',
    'dataFormats.json.parse("\\"\\\\ud83d\\u{de00}\\"")'
  ]);

  /**
   * @type {ReadonlyArray<string>} What a program looks at of the text it made,
   * `t`: every way there is to take a string apart, count it, order it, or find
   * something in it, and the names a text can be.
   */
  static #LOOKS = Object.freeze([
    't', 't.length', 't.displayWidth', 't as Array', 't.split("")',
    't.split("\\u{d83d}")', 't.split("\\u{de00}")', 't.split("\\u{d83d, de00}")',
    't.split("\\u{ffff}")', 't[0] ?? @none', 't[1] ?? @none', 't[1..]',
    't[..!2]', 't[1..3]', 't.locate(#char("\\u{de00}")) ?? @none',
    't.locateLast(#char("\\u{d83d}")) ?? @none',
    't.locate(#char("\\u{ffff}")) ?? @none',
    't.startsWith(#char("\\u{d83d}"))', 't.endsWith(#char("\\u{de00}"))',
    '`${t[0] ?? ""}${t[1] ?? ""}`',
    't.locateSeq("\\u{d83d, de00}") ?? @none',
    't.locateLastSeq("\\u{d83d, ffff}") ?? @none',
    't.locateSeq("\u{1f600}") ?? @none',
    't.startsWithSeq("\\u{d83d}")', 't.startsWithSeq("\\u{d83d, ffff}")',
    't.endsWithSeq("\\u{de00}")', 't.endsWithSeq("\\u{ffff, de00}")',
    't == "\u{1f600}"', 't == (t as Array as String)',
    't :<=>: "\\u{d83d}"', 't :<=>: "\\u{d83d, ffff}"',
    't :<=>: "\\u{d83d, ffff, de00}"', 't :<=>: "\u{1f600}"',
    't :<=>: "\\u{d83d, de00}"',
    '{ (t): 1, "\u{1f600}": 2, "\\u{d83d, ffff}": 3, "\\u{d83d}": 4 }',
    '{ (t): 1 }[t]', '{ (t): 1 }["\u{1f600}"] ?? @none',
    '`${t, maxWidth: 1}|`', '`${t, maxWidth: 2}|`', '`${t, minWidth: 6}|`',
    '`$debug{t, maxLength: 1}`', '`$debug{t, maxLength: 2}`',
    '`$debug{[t]}`', '`$fval1{{ (t): { (t): 1 }.keys() }}`', '`${[t, t], array: { sep: "" }}`',
    't.map(fn (-, x) => x) == t', 't as Symbol', '(t as Symbol as String) == t',
    'messageOf(`{ $quote{t}: 1, $quote{t}: 2 }`)', 'messageOf(`"${t}" ~`)'
  ]);

  /**
   * @type {string} The declaration of a function which gets the message of the
   * error that parsing a text as FVAL1 is.
   */
  static #MESSAGE_OF =
    'fn messageOf(text) { try { return dataFormats.fval1.parse(text) }'
    + ' catch (e) { return errors.messageOf(e) } }';

  /**
   * Gets the twin of a program, or of what one wrote.
   *
   * @param {string} text The program, or its output.
   * @returns {string} The twin's.
   */
  static twinOf(text) {
    return text.replaceAll(TextGenerator.#TRAIL, TextGenerator.#OTHER_LEAD);
  }

  /**
   * Makes a string literal, or the literal text of a template.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The text, less its quotes.
   */
  static #content(random) {
    const points = [];

    for (let i = random.below(5); i > 0; i--) {
      points.push(random.pick(TextGenerator.#POINTS));
    }

    return points.join('');
  }

  /**
   * Makes an expression which makes a text.
   *
   * @param {GeneratorRandom} random The source.
   * @param {number} depth How many more expressions it may have within it.
   * @returns {string} The expression.
   */
  static #text(random, depth) {
    const content = () => TextGenerator.#content(random);

    if (depth === 0) {
      return `"${content()}"`;
    }

    const text  = () => TextGenerator.#text(random, depth - 1);
    const index = () => random.below(4);

    return random.pick([
      () => `"${content()}"`,
      () => `\`${content()}\${${text()}}${content()}\${${text()}}${content()}\``,
      () => `\`\${${text()}, maxWidth: ${index()}}\${${text()}}\``,
      () => `\`\${[${text()}, ${text()}, ${text()}], array: {`
        + ` sep: "${content()}", lastSep: "${content()}",`
        + ` open: "${content()}", close: "${content()}" }}\``,
      () => `[...${text()}, ...${text()}] as String`,
      () => `(${text()}).map(fn (i, x) => (i == ${index()}) ?`
        + ` #char("${random.pick(['\\u{d83d}', '\\u{de00}', '\\u{ffff}'])}")`
        + ' : x)',
      () => `(${text()})[${index()}..]`,
      () => `(${text()})[..!${index()}]`,
      () => `(${text()}).split("${random.pick(['a', '\\u{ffff}'])}")[0]`,
      () => `{ (${text()}): 1 }.keys()[0].string`,
      () => `(${text()}) as Symbol as String`,
      () => `dataFormats.fval1.parse(\`$quote{${text()}}\`)`
    ])();
  }

  static {
    Object.freeze(this);
  }
}
