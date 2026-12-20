import { NameOrder } from './NameOrder.js';

/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/**
 * @typedef {{ text: string, isCode: boolean }} TypeHeadingPart A part of a
 *   heading: its text, and whether that is code.
 */

/**
 * A method's name, as the reference writes it: in the heading of its entry, in
 * a summary, and in its signature (see "A method reference" in
 * `docs/development/documentation-guidelines.md`). A method which an operator
 * calls is headed by the operator's name in words and then its uses, from the
 * one table here, and any other by its name as it is called.
 */
export class MethodName {
  /** @type {string} The name, as Flan has it: `get length`, or `op []`. */
  #name;

  /**
   * @type {?{ words: string, uses: ReadonlyArray<string>, isMore: boolean }}
   * The operator which calls it: its name in words, the forms which call the
   * method, and whether there are others of them; or `null` for a method which
   * none calls.
   */
  #operator;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name, as Flan has it.
   * @param {?{ arity: number, optCount: number }} [args] How many positional
   *   arguments it has, required and optional, which tell the prefix use of
   *   `+` and `-` from the binary one; or `null` (the default) if that is not
   *   known, for both.
   * @param {?string} [argName] The name of its first argument, whose first
   *   letter is what the use of the index operator has in its brackets: `x[k]`
   *   for `key`; or `null` (the default) if that is not known, for `x[i]`.
   */
  constructor(name, args = null, argName = null) {
    this.#name     = name;
    this.#operator = MethodName.#operatorOf(name, args, argName);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The heading of its entry. */
  get heading() {
    if (this.#operator === null) {
      return `\`${this.isGetter ? this.called : `${this.called}()`}\``;
    }

    const { words, uses, isMore } = this.#operator;
    const isOne  = (uses.length === 1) && !isMore;
    const listed = uses.map((use) => `\`${use}\``)
      .join(isMore ? ', ' : ' and ');

    return `${words} operator${isOne ? '' : 's'} ${listed}`
      + `${isMore ? ', and the like' : ''}`;
  }

  /**
   * @returns {string} The name as a call or a signature writes it, with the
   * dot: `.length`, `.locate`, or `."op []"`.
   */
  get called() {
    const name = this.isGetter
      ? this.#name.slice(MethodName.#GETTER_PREFIX.length)
      : this.#name;

    return /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `."${name}"`;
  }

  /**
   * @returns {Array<TypeHeadingPart>} The heading of its entry, in parts: the
   * name as it is called; or for a method which an operator calls, the
   * operator's name in words, and then its uses.
   */
  get headingParts() {
    const codes = this.uses.map((text) => ({ text, isCode: true }));

    if (this.#operator === null) {
      return codes;
    }

    const prose = (text) => ({ text, isCode: false });
    const { words, isMore } = this.#operator;
    const isOne = (codes.length === 1) && !isMore;

    return [
      prose(`${words} operator${isOne ? '' : 's'} `),
      ...codes.flatMap((code, i) =>
        (i === 0) ? [code] : [prose(isMore ? ', ' : ' and '), code]),
      ...(isMore ? [prose(', and the like')] : [])
    ];
  }

  /** @returns {boolean} Whether it is a getter. */
  get isGetter() {
    return this.#name.startsWith(MethodName.#GETTER_PREFIX);
  }

  /** @returns {boolean} Whether an operator calls it. */
  get isOperator() {
    return this.#operator !== null;
  }

  /**
   * @returns {string} What the entries are sorted by: the operator's words, or
   * the name without `get`.
   */
  get sortKey() {
    return (this.#operator === null)
      ? this.called.slice(1)
      : `${this.#operator.words} ${this.#name}`;
  }

  /**
   * @returns {ReadonlyArray<string>} The forms which call it, as a summary has
   * them: an operator's uses, or the name as a call writes it, with a method's
   * `()`.
   */
  get uses() {
    return (this.#operator === null)
      ? [this.isGetter ? this.called : `${this.called}()`]
      : this.#operator.uses;
  }

  //
  // Static members
  //

  /** @type {string} What a getter's name begins with. */
  static #GETTER_PREFIX = 'get ';

  /**
   * @type {ReadonlyMap<string, string>} The names in words of the operators,
   * and of the forms which are written like none. An anchor has no punctuation,
   * so it is the words which make that of each entry on a page its own.
   */
  static #WORDS = new Map([
    ['[]',              'Index'],
    ['[..]',            'Inclusive slice'],
    ['[..!]',           'Exclusive slice'],
    ['()',              'Call'],
    ['new',             'Construction'],
    ['as',              'Coercion'],
    ['as from',         'Class-side coercion'],
    ['instanceof',      'Instance-test'],
    ['instanceof from', 'Instance-test'],
    ['+',               'Plus'],
    ['-',               'Minus'],
    ['*',               'Multiplication'],
    ['/',               'Division'],
    ['%',               'Remainder'],
    ['**',              'Exponentiation'],
    ['<<',              'Left shift'],
    ['>>',              'Right shift'],
    ['&',               'Bitwise and'],
    ['^',               'Bitwise exclusive or'],
    ['|',               'Bitwise or'],
    ['~',               'Bitwise not'],
    ['!',               'Logical not'],
    [':==:',            'Data-model equality'],
    [':!=:',            'Data-model inequality'],
    [':<=>:',           'Trinary compare'],
    [':<:',             'Data-model less-than'],
    [':<=:',            'Data-model less-or-equal'],
    [':>:',             'Data-model greater-than'],
    [':>=:',            'Data-model greater-or-equal'],
    ['==',              'Intra-type equality'],
    ['!=',              'Intra-type inequality'],
    ['<=>',             'Quaternary compare'],
    ['<',               'Intra-type less-than'],
    ['<=',              'Intra-type less-or-equal'],
    ['>',               'Intra-type greater-than'],
    ['>=',              'Intra-type greater-or-equal']
  ]);

  /**
   * @type {ReadonlyMap<string, ReadonlyArray<string>>} The uses of each method
   * of a value (`op ...`) which are not just the operator between two operands.
   */
  static #USES = new Map([
    ['[]',              ['x[i]']],
    ['[..]',            ['x[i..j]']],
    ['[..!]',           ['x[i..!j]']],
    ['()',              ['f(x)']],
    ['new',             ['new C(x)']],
    ['as',              ['x as C']],
    ['as from',         ['x as C']],
    ['instanceof from', ['x instanceof C']],
    ['~',               ['~x']],
    ['!',               ['!x']],
    ['==',              ['x == y', 'x != y']],
    [':==:',            ['x :==: y', 'x :!=: y']],
    ['<=>',             ['x <=> y', 'x < y']],
    [':<=>:',           ['x :<=>: y', 'x :<: y']]
  ]);

  /**
   * Compares two methods' names for sorting: the ones which operators call are
   * first, and either sort is in alphabetical order.
   *
   * @param {MethodName} a One name.
   * @param {MethodName} b The other.
   * @returns {number} Negative, positive, or zero, as `sort()` takes it.
   */
  static compare(a, b) {
    return (a.isOperator === b.isOperator)
      ? NameOrder.compare(a.sortKey, b.sortKey)
      : (Number(b.isOperator) - Number(a.isOperator));
  }

  /**
   * Makes the name of a method. For some operators, how the name is written is
   * by the arguments too.
   *
   * @param {ReferenceFunction} method The method, named as Flan names it.
   * @returns {MethodName} The name.
   */
  static of({ name, args }) {
    const countOf = (kind) => args.filter((arg) => arg.kind === kind).length;

    return new MethodName(
      name, { arity: countOf('required'), optCount: countOf('opt') },
      args[0]?.name ?? null);
  }

  /**
   * Finds the operator which calls a method of a name.
   *
   * @param {string} name The name.
   * @param {?{ arity: number, optCount: number }} args How many arguments it
   *   has, or `null`.
   * @param {?string} argName The name of its first argument, or `null`.
   * @returns {?{ words: string, uses: ReadonlyArray<string>,
   *   isMore: boolean }} What the field says.
   */
  static #operatorOf(name, args, argName) {
    const [, kind, operator] = /^(op|infix) (.*)$/.exec(name) ?? [];
    const words              = MethodName.#WORDS.get(operator);

    if (words === undefined) {
      return null;
    } else if (kind === 'infix') {
      // The intrinsics object has a method for each binary operator.
      const use = `x ${operator} ${/^[a-z]/.test(operator) ? 'C' : 'y'}`;

      return { words, uses: [use], isMore: false };
    } else if ((operator === '[]') && (argName !== null)) {
      return { words, uses: [`x[${argName[0]}]`], isMore: false };
    }

    const uses = MethodName.#USES.get(operator);

    if (uses !== undefined) {
      return { words, uses, isMore: operator.includes('<=>') };
    }

    const isPrefixed = (operator === '+') || (operator === '-');
    const binary     = `x ${operator} y`;

    if (!isPrefixed || (args?.arity === 1)) {
      return { words, uses: [binary], isMore: false };
    }

    const isBinary = (args === null) || (args.optCount !== 0);

    return {
      words,
      uses:   [`${operator}x`, ...(isBinary ? [binary] : [])],
      isMore: false
    };
  }

  static {
    Object.freeze(this);
  }
}
