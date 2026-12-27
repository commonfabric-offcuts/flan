import { ProgramValues } from './ProgramValues.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * The writer of one of `ControlGenerator`'s programs: a tree of statements and
 * expressions made from the seeded source, with the names in scope at the point
 * being written. Every loop counts its rounds and ends after a few, so every
 * program ends. Most programs are meant to run; some are wrong on purpose.
 * Runtime-neutral.
 */
export class ControlProgram {
  /** @type {GeneratorRandom} The source. */
  #random;

  /** @type {Array<string>} The names of the blocks around the point. */
  #blocks = [];

  /** @type {Array<string>} The names of the variables in scope. */
  #variables = [];

  /** @type {number} How many names have been made. */
  #nameCount = 0;

  /**
   * Constructs an instance.
   *
   * @param {GeneratorRandom} random The source.
   */
  constructor(random) {
    this.#random = random;
  }

  //
  // Instance members
  //

  /**
   * Makes the program. This is called once.
   *
   * @returns {string} The program.
   */
  text() {
    const random  = this.#random;
    const imports = new Set();

    for (let i = random.below(3); i > 0; i--) {
      imports.add(random.pick(ControlProgram.#IMPORTS));
    }

    const lines = this.#statements(0, random.inRange(1, 4), true);

    for (const use of [...imports].flatMap(({ uses }) => uses)) {
      lines.push(ControlProgram.#printed(
        `try { => ${use} } catch (e) { => coreErrors.messageOf(e) }`));
    }

    if (random.chance(0.7)) {
      lines.push(`=> ${this.#expression(0)}`);
    }

    // Only the sources which are used: any other import would be an error.
    const body    = lines.join('\n');
    const sources = ControlProgram.#SOURCES
      .filter(({ name }) => body.includes(`${name}.`))
      .map(({ name, source }) => `import ${name} from ${source}`);

    return `${[...sources, ...[...imports].map((i) => i.text), body].join('\n')}\n`;
  }

  /**
   * Makes a `block` expression.
   *
   * @param {number} depth How deep it is.
   * @returns {string} The expression.
   */
  #block(depth) {
    const name = this.#name('block');

    this.#blocks.push(name);

    const body   = this.#body(depth);
    const value  = this.#expression(depth + 1);
    const result = this.#random.pick([
      '', `; => ${value}`, `; => ?${value}`, `; break ${name} ${value}`
    ]);

    this.#blocks.pop();
    return this.#valued(`(block ${name} { ${body}${result} })`);
  }

  /**
   * Makes the statements of a body, which are never none.
   *
   * @param {number} depth How deep the construct is.
   * @returns {string} The statements.
   */
  #body(depth) {
    const list = this.#statements(depth + 1, this.#random.below(3), false);
    return (list.length === 0) ? 'void' : list.join('; ');
  }

  /**
   * Makes an expression.
   *
   * @param {number} depth How deep it is.
   * @returns {string} The expression.
   */
  #expression(depth) {
    const random = this.#random;
    const inner  = () => this.#expression(depth + 1);

    if (depth > 3) {
      return ((this.#variables.length !== 0) && random.chance(0.3))
        ? random.pick(this.#variables)
        : ProgramValues.pick(random);
    }

    const kinds = [
      () => this.#block(depth),
      () => this.#try(depth),
      () => this.#while(depth),
      () => `[${inner()}, ${inner()}]`,
      () => `{ a: ${inner()} }`,
      () => `(if (${random.pick(['true', 'true', 'true', 'false', 'false', '1 == 1', '1'])}) { => ${inner()} } else { => ${inner()} })`,
      () => `(fn () { ${this.#body(depth)}; return ${inner()} })()`,
      () => `(${inner()} ${random.pick(['+', '==', '!=', '*', '??'])} ${inner()})`,
      () => random.pick(ControlProgram.#FAILING),
      () => this.#format(),
      () => random.pick(ControlProgram.#CORE_USES),
      () => ProgramValues.pick(random)
    ];

    if (this.#blocks.length !== 0) {
      const name = random.pick(this.#blocks);

      kinds.push(
        () => `(break ${name} ${random.pick(['', '?'])}${inner()})`,
        () => `(break ${name})`,
        () => `(breaker ${name})`);
    }

    if (this.#variables.length !== 0) {
      kinds.push(() => random.pick(this.#variables));
    }

    return random.pick(kinds)();
  }

  /**
   * Makes an expression which uses a data format.
   *
   * @returns {string} The expression.
   */
  #format() {
    const random = this.#random;
    const format = `coreDataFormats.${random.pick(ControlProgram.#FORMATS)}`;
    const value  = ProgramValues.pick(random);

    return random.pick([
      () => `${format}.parse(${random.pick(ControlProgram.#FORMAT_TEXTS)})`,
      () => `${format}.parse(${format}.write(#0x[], ${value}))`,
      () => `${format}.write(stdout, ${value}${random.pick(ControlProgram.#FORMAT_OPTIONS)})`,
      () => `${format}.name`,
      () => format
    ])();
  }

  /**
   * Makes a name which nothing else has.
   *
   * @param {string} prefix What it begins with.
   * @returns {string} The name.
   */
  #name(prefix) {
    this.#nameCount++;
    return `${prefix}${this.#nameCount}`;
  }

  /**
   * Makes a statement.
   *
   * @param {number} depth How deep it is.
   * @returns {string} The statement.
   */
  #statement(depth) {
    const random = this.#random;
    const value  = () => this.#expression(depth + 1);

    return random.pick([
      () => {
        const text = value();
        const name = this.#name('x');
        this.#variables.push(name);
        return `let ${name} = ${text}`;
      },
      () => ((this.#variables.length === 0)
        ? 'void'
        : `${random.pick(this.#variables)} = ${value()}`),
      () => ControlProgram.#printed(value()),
      () => ControlProgram.#printed(value()),
      () => `unused const ${this.#name('u')} = ${value()}`,
      () => `unused const ${this.#name('u')} = ${this.#try(depth)}`,
      () => (random.chance(0.3)
        ? this.#throw()
        : 'stdout.printStr("p\\n")'),
      () => (random.chance(0.3)
        ? `intrinsics.exit.break(${random.pick(['', '0', '3', '@x', '300', '-1'])})`
        : 'stdout.printStr("q\\n")')
    ])();
  }

  /**
   * Makes statements, with a use of each variable they declare, so that none
   * is unused. The variables stay in scope after them only at the top level.
   *
   * @param {number} depth How deep they are.
   * @param {number} count How many to make, but for the uses.
   * @param {boolean} isTop Whether they are at the top level.
   * @returns {Array<string>} The statements.
   */
  #statements(depth, count, isTop) {
    const outer    = this.#variables.length;
    const result   = Array.from({ length: count },
      () => this.#statement(depth));
    const declared = this.#variables.slice(outer);

    if (declared.length !== 0) {
      result.push(
        `unused const ${this.#name('u')} = [${declared.join(', ')}]`);
    }

    if (!isTop) {
      this.#variables.length = outer;
    }

    return result;
  }

  /**
   * Makes a statement which throws. Most of the time it is in an `if`, since a
   * statement after a plain `throw` is a syntax error.
   *
   * @returns {string} The statement.
   */
  #throw() {
    const text = `throw ${this.#random.pick(ControlProgram.#THROWN)}`;

    return this.#random.chance(0.8) ? `if (true) { ${text} }` : text;
  }

  /**
   * Makes a `try` expression.
   *
   * @param {number} depth How deep it is.
   * @returns {string} The expression.
   */
  #try(depth) {
    const random = this.#random;
    const body   = this.#body(depth);
    const result = random.pick([
      () => '',
      () => `; => ${this.#expression(depth + 1)}`,
      () => `; => ${random.pick(ControlProgram.#FAILING)}`,
      () => `; throw ${random.pick(ControlProgram.#THROWN)}`
    ])();
    const parts  = [`try { ${body}${result} }`];
    const form   = random.below(4);

    if (form < 2) {
      const e       = this.#name('e');
      const handler = random.pick([
        () => `=> ${e}.problem`,
        () => `=> [${e}.problem, ${e}.stack, ${e}.cause ?? @none]`,
        () => `=> coreErrors.messageOf(${e})`,
        () => `=> ${e}.class.name`,
        () => `throw ${e}`,
        () => `throw { #wrap@1 {}, cause: ${e} }`,
        () => `unused const ${this.#name('u')} = ${e}; => ${this.#expression(depth + 1)}`
      ])();
      parts.push(`catch (${e}) { ${handler} }`);
    } else if (form === 2) {
      parts.push(`catch { => ${this.#expression(depth + 1)} }`);
    }

    if ((form === 3) || random.chance(0.3)) {
      parts.push(`finally { stdout.printStr("${this.#name('finally')}\\n") }`);
    }

    return this.#valued(`(${parts.join(' ')})`);
  }

  /**
   * Gives an expression which may produce `void` a value for when it does,
   * most of the time, since a program ends where `void` is used as a value.
   *
   * @param {string} expression The expression.
   * @returns {string} The expression to use.
   */
  #valued(expression) {
    return this.#random.chance(0.8) ? `(${expression} ?? @none)` : expression;
  }

  /**
   * Makes a `while` expression, in a block with the variable which counts its
   * rounds.
   *
   * @param {number} depth How deep it is.
   * @returns {string} The expression.
   */
  #while(depth) {
    const random = this.#random;
    const i      = this.#name('i');
    const block  = this.#name('loop');
    const rounds = random.below(6);
    const parts  = [`${i} += 1`, `if (${i} > ${rounds}) { break }`];

    if (random.chance(0.5)) {
      parts.push(`if (${i} == ${random.below(5)}) { continue }`);
    }

    if (random.chance(0.6)) {
      const value = random.pick([
        () => '', () => ` ${i}`, () => ` ?${i}`,
        () => ` ${this.#expression(depth + 1)}`
      ])();
      parts.push(`if (${i} == ${random.below(5)}) { break${value} }`);
    }

    if (random.chance(0.4)) {
      parts.push(this.#body(depth));
    }

    const condition = random.pick(
      ['true', 'true', 'true', `${i} < ${rounds}`, `${i} < ${rounds}`, '1']);
    const loop      = `while (${condition}) { ${parts.join('; ')} }`;

    return `(block ${block} { let ${i} = 0; const ?r = ${loop}; => [r ?? @none, ${i}] })`;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<{ name: string, source: string }>} The `core:` sources
   * which the expressions here use, each with the name it is imported under,
   * which is one that `--eval` does not bind itself, so that a program runs the
   * same in each mode.
   */
  static #SOURCES = Object.freeze([
    { name: 'coreBase', source: 'core:base' },
    { name: 'coreDataFormats', source: 'core:dataFormats' },
    { name: 'coreErrors', source: 'core:errors' },
    { name: 'coreTty', source: 'core:tty' }
  ]);

  /** @type {ReadonlyArray<string>} The names of the data formats. */
  static #FORMATS = Object.freeze(
    ['debug', 'flanCode', 'fval1', 'fvj1', 'json', 'jsonc', 'string']);

  /** @type {ReadonlyArray<string>} Texts for a data format to read. */
  static #FORMAT_TEXTS = Object.freeze([
    '"[1, 2]"', '"{a: 1}"', '"\\"s\\""', '"1e400"', '"[1,"', '"fvj1:[1]"',
    '"#T(1)"', '"@a"', '"{\\"a\\": 1}"', '"// c\\n[1]"', '"\\u{d800}"',
    '#0x[5b 31 5d]', '#0x[ff]', '"-0"', '"#0x[01]"', '"[hole]"',
    '"{\\"a\\":1,\\"a\\":2}"', '"  7  "', '""', '1'
  ]);

  /** @type {ReadonlyArray<string>} Options of a data format's `write`. */
  static #FORMAT_OPTIONS = Object.freeze([
    '', '', ', layout: @compact', ', layout: @indented', ', indent: 3',
    ', prefixed: true', ', width: 10', ', bogus: 1'
  ]);

  /** @type {ReadonlyArray<string>} Uses of the `core:` sources. */
  static #CORE_USES = Object.freeze([
    'intrinsics.exit', 'intrinsics.exit.class',
    '(intrinsics.exit == intrinsics.exit)', 'coreBase.Breaker', 'coreBase.Error',
    '(coreBase.Int == Int)', 'coreErrors.messageOf(#core.problem.DivisionByZero@1 {})',
    'coreErrors.messageOf(1)', 'coreTty.modeOf("#ffffff")', 'coreTty.modeOf("x")',
    'coreTty.defaultPalettes.dark.int', 'coreTty.resolvePalette(@dark)',
    'coreTty.overlayPalette(coreTty.defaultPalettes.dark, { int: { bold: true } })'
  ]);

  /**
   * @type {ReadonlyArray<string>} Expressions which fail, each in its own way.
   */
  static #FAILING = Object.freeze([
    '(1 / 0)', '[1][@x]', '[1][5]', '{ a: 1 }.b', '("a" + 1)', '(1 < "a")',
    '((2 ** 70) << 99999999)', 'Int(1)', '"a".nope()',
    'coreDataFormats.fval1.parse("[1,")', 'coreDataFormats.json.parse("{")'
  ]);

  /** @type {ReadonlyArray<string>} Values to throw. */
  static #THROWN = Object.freeze([
    '#my.Oops@1 { x: 1 }', '#a@1(1)', '#core.problem.DivisionByZero@1 {}',
    '#e@1 {}', '#"T"(1)', '#e@1 { k: [1] }', '1', '{ #a@1 {} }'
  ]);

  /**
   * @type {ReadonlyArray<{ text: string, uses: ReadonlyArray<string> }>}
   * Imports, each with expressions which use what it imports.
   */
  static #IMPORTS = Object.freeze([
    { text: 'import { json: j, fval1 } from core:dataFormats',
      uses: ['j', 'fval1.name', 'j.write(stdout, [1.5])'] },
    { text: 'import fm from core:dataFormats',
      uses: ['fm.json', 'fm.debug.name', 'fm.fval1.parse("[1]")'] },
    { text: 'import c from core:',
      uses: ['c.base', 'c.dataFormats.json'] },
    { text: 'import { intrinsics: ci } from core:intrinsics',
      uses: ['ci == intrinsics', 'ci."infix +"(1, 2)', 'ci.exit'] },
    { text: 'import { Breaker, Error: E } from core:base',
      uses: ['Breaker', 'E', 'Breaker == intrinsics.exit.class'] },
    { text: 'import { messageOf, locationOf } from core:errors',
      uses: [
        'messageOf(#core.problem.DivisionByZero@1 {})',
        'locationOf({ path: "p", start: 0, length: 1 }, "ab")'
      ] },
    { text: 'import { limits } from core:implementation',
      uses: ['limits.recursionDepth', 'limits.fvj1'] }
  ]);

  /**
   * Makes a statement which writes a value.
   *
   * @param {string} value The value.
   * @returns {string} The statement.
   */
  static #printed(value) {
    return `coreDataFormats.debug.write(stdout, ${value}, layout: @compact); stdout.printStr("\\n")`;
  }

  static {
    Object.freeze(this);
  }
}
