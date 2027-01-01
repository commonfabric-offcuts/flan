/**
 * A case of the check of how `flan`'s time grows with its input: a program made
 * to any size, which takes time in proportion to its size where nothing is
 * wrong. It is either run, or checked with `--check`, which then reports as
 * many problems as its size. The size it is first run at takes some tens of
 * msec, well over what starting `flan` does. Runtime-neutral.
 */
export class TimeCase {
  /** @type {string} The name. */
  #name;

  /** @type {number} The size to run it at first. */
  #size;

  /** @type {(size: number) => string} Function that makes the program. */
  #textOf;

  /** @type {boolean} Whether to check the program, and not run it. */
  #isCheck;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {number} size The size to run it at first.
   * @param {(size: number) => string} textOf Function that makes the program of
   *   a size.
   * @param {{ isCheck?: boolean }} [options] The options. With `isCheck`, the
   *   program is checked with `--check`, and not run (`false` by default).
   */
  constructor(name, size, textOf, { isCheck = false } = {}) {
    this.#name    = name;
    this.#size    = size;
    this.#textOf  = textOf;
    this.#isCheck = isCheck;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether to check the program, and not run it. */
  get isCheck() {
    return this.#isCheck;
  }

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {number} The size to run it at first. */
  get size() {
    return this.#size;
  }

  /**
   * Makes the program of a size.
   *
   * @param {number} size The size.
   * @returns {string} The program.
   */
  textOf(size) {
    return this.#textOf(size);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<TimeCase>} The cases. */
  static ALL = Object.freeze([
    // Text to read.
    new TimeCase('comments', 400000, (n) => `${'// c\n'.repeat(n)}1`),
    new TimeCase('a long string', 1000000,
      (n) => `"${'a'.repeat(n)}".length`),
    new TimeCase('escapes', 200000, (n) => `"${'\\n'.repeat(n)}".length`),
    new TimeCase('statements', 4000,
      (n) => TimeCase.#list(n, () => 'stdout.printStr("")', '\n')),
    new TimeCase('variables', 3000, (n) =>
      `${TimeCase.#list(n, (i) => `const x${i} = ${i}`, '\n')}\n=> [${TimeCase.#list(n, (i) => `x${i}`)}].length`),
    new TimeCase('functions', 2000, (n) =>
      `${TimeCase.#list(n, (i) => `fn f${i}() => ${i}`, '\n')}\n=> [${TimeCase.#list(n, (i) => `f${i}`)}].length`),
    new TimeCase('nested classes', 400, (n) => {
      const open = TimeCase.#list(n, (i) => `unused static class C${i} {`, ' ');

      return `unused fn f() { unused class Root { ${open} unused static const x = 1 ${'}'.repeat(n + 1)} }`;
    }),
    new TimeCase('class members', 150, (n) => {
      const members = TimeCase.#list(n, (i) =>
        `unused const c${i} = ${i}\nunused let l${i} = ${i}\n`
        + `public m${i}() => ${i}\nunused fn f${i}() => ${i}\n`
        + `unused class MC${i} {}\n`
        + `unused static const sc${i} = ${i}\nunused static let sl${i} = ${i}\n`
        + `static public sm${i}() => ${i}\nunused static fn sf${i}() => ${i}\n`
        + `unused static class SMC${i} {}`, '\n');

      return `class Wide {\n${members}\n}\n=> new Wide().m0()`;
    }),
    new TimeCase('operators', 6000, (n) => TimeCase.#list(n, () => '1', ' + ')),
    new TimeCase('a chain of calls', 4000,
      (n) => `[1]${'.concat([])'.repeat(n)}.length`),

    // Problems to report.
    new TimeCase('unbound names, checked', 4000,
      (n) => TimeCase.#list(n, (i) => `x${i}.foo`, '\n'), { isCheck: true }),
    new TimeCase('unused functions, checked', 4000, (n) =>
      TimeCase.#list(n, (i) => `fn f${i}() {\n  fn g() => ${i}\n}\nf${i}()`, '\n'),
    { isCheck: true }),

    // Literals.
    new TimeCase('array elements', 20000,
      (n) => `[${TimeCase.#list(n, String)}].length`),
    new TimeCase('array elements, evaluated', 8000,
      (n) => `const x = 5; => [${TimeCase.#list(n, () => 'x')}].length`),
    new TimeCase('array spreads', 8000,
      (n) => `const a = [1]; => [${TimeCase.#list(n, () => '...a')}].length`),
    new TimeCase('record fields', 8000,
      (n) => `{${TimeCase.#list(n, (i) => `k${i}: ${i}`)}}.size`),
    new TimeCase('record fields, evaluated', 4000, (n) =>
      `const x = 5; => {${TimeCase.#list(n, (i) => `k${n - i}: x`)}}.size`),
    new TimeCase('record spreads', 4000,
      (n) => `{${TimeCase.#list(n, (i) => `...{ k${i}: 1 }`)}}.size`),
    new TimeCase('array items of every kind', 3000, (n) =>
      `const x = 5; const a = [1]; => [${TimeCase.#list(n, () => '1, x, ?x, ...a, hole * x')}].length`),
    new TimeCase('record entries of every kind', 1500, (n) =>
      `const x = 5; const r = { z: 1 }; => {${TimeCase.#list(n, (i) => `a${i}: 1, b${i}: x, c${i}: ?x, ...r`)}}.size`),
    new TimeCase('record entries and `delete`s', 2000, (n) =>
      `const x = 5; => {${TimeCase.#list(n, (i) => `k${i}: x, j${i}: delete`)}}.size`),
    new TimeCase('template holes', 4000,
      (n) => `\`${'${1} '.repeat(n)}\`.length`),

    // Arguments.
    new TimeCase('positional arguments', 6000,
      (n) => `(fn (...a) => a.length)(${TimeCase.#list(n, String)})`),
    new TimeCase('keyword arguments', 4000, (n) =>
      `(fn (...: k) => k.size)(${TimeCase.#list(n, (i) => `k${i}: 0`)})`),
    new TimeCase('keyword arguments, evaluated, after a spread', 4000, (n) =>
      `const x = 5; => (fn (...: k) => k.size)(...[], ${TimeCase.#list(n, (i) => `k${i}: x`)})`),
    new TimeCase('computed keyword arguments', 4000, (n) =>
      `#.m(...[], ${TimeCase.#list(n, (i) => `(@k${i}): 0`)}).keywords.size`),
    new TimeCase('keyword spreads', 4000, (n) =>
      `#.m(${TimeCase.#list(n, (i) => `...: { k${i}: 0 }`)}).keywords.size`),
    new TimeCase('keyword arguments of every kind', 1500, (n) =>
      `const x = 5; const r = { z: 1 }; => (fn (...: k) => k.size)(${TimeCase.#list(n, (i) => `a${i}: 1, b${i}: x, c${i}: ?x, ...: r`)})`),
    new TimeCase('a message\'s keyword arguments', 4000, (n) =>
      `#.m(${TimeCase.#list(n, (i) => `k${i}: 0`)}).keywords.size`),

    // Evaluation.
    new TimeCase('a loop', 30000,
      (n) => `let i = 0; while (i < ${n}) { i += 1 }; => i`),
    new TimeCase('calls in a loop', 10000, (n) =>
      `fn f(x) => x + 1; let i = 0; while (i < ${n}) { i = f(i) }; => i`),
    new TimeCase('garbage made in a loop', 10000, (n) =>
      `let i = 0; let a = []; while (i < ${n}) { a = [i, { k: i }]; i += 1 }; => a.length`),
    new TimeCase('garbage made after a peak of what is live', 6000, (n) => {
      const zeros = TimeCase.#list(n, () => '0');
      const maps  = TimeCase.#list(8, () => 'a.map(fn (-, -) => fn () => 0)');
      const fns   = TimeCase.#list(8, () => 'fn () => 0');

      return `fn peak() { const a = [${zeros}]; => [${maps}].length }\n`
        + `const c = peak(); let i = 0; while (i < ${4 * n}) { unused const f = [${fns}]; i += 1 }; => c`;
    }),
    new TimeCase('errors caught in a loop', 10000, (n) =>
      `let i = 0; while (i < ${n}) { try { throw #a@1 {} } catch { void }; i += 1 }; => i`),
    new TimeCase('writes in a loop', 10000, (n) =>
      `let i = 0; while (i < ${n}) { stdout.printStr("x\\n"); i += 1 }`),
    new TimeCase('closures', 15000, (n) =>
      `const a = [${TimeCase.#list(n, () => '0')}].map(fn (i, -) => fn () => i); => a.length`),

    // Methods.
    new TimeCase('`map` and `filter`', 8000, (n) =>
      `const a = [${TimeCase.#list(n, String)}]; => a.map(fn (-, x) => x + 1).filter(fn (-, x) => x > 5).length`),
    new TimeCase('`==`', 15000, (n) =>
      `const a = [${TimeCase.#list(n, String)}]; const b = [${TimeCase.#list(n, String)}]; => a == b`),
    new TimeCase('slices of an array, in turn', 4000, (n) =>
      `const a = [${TimeCase.#list(n, String)}]; let i = 0; let c = 0; while (i < ${n}) { c += a[i..i].length; i += 1 }; => c`),
    new TimeCase('the rest of an array, again and again', 10000,
      (n) => TimeCase.#rests(`[${TimeCase.#list(n, String)}]`)),
    new TimeCase('the rest of an array with an object at its end', 10000,
      (n) => TimeCase.#rests(`[${TimeCase.#list(n, String)}, Int]`)),
    new TimeCase('all of an array but its last, again and again', 10000,
      (n) => TimeCase.#rests(`[Int, ${TimeCase.#list(n, String)}]`, '0..!x.length - 1')),
    new TimeCase('an array grown at its end', 20000,
      (n) => TimeCase.#steps(n, '[]', 'x.append(i)')),
    new TimeCase('an array grown at its start', 20000,
      (n) => TimeCase.#steps(n, '[]', '[i, ...x]')),
    new TimeCase('an array added to at one end and taken from at the other', 10000,
      (n) => TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`, '[...x[1..], i]')),
    new TimeCase('a stack, held as an array', 10000,
      (n) => TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`,
        'x.append(i, i)[0..!x.length + 1].append(i)[0..!x.length]')),
    new TimeCase('an array added to again and again, from one base', 10000, (n) =>
      `const a = [${TimeCase.#list(n, String)}]; let i = 0; let c = 0; while (i < ${n}) { c += a.append(i).length; i += 1 }; => c`),
    new TimeCase('an array with its two halves swapped, again and again', 10000, (n) =>
      TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`, `x[0..!${n} / 2].concat(x[${n} / 2..])`)),
    new TimeCase('an array with each element changed', 10000, (n) =>
      TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`, 'x.with(i, "a")')),
    new TimeCase('an array in a record, with each element changed', 10000,
      (n) => `let r = { a: [${TimeCase.#list(n, String)}] }; let i = 0; while (i < ${n}) { r = r.with(@a, r[@a].with(i, "a")); i += 1 }; => r.size`),
    new TimeCase('an array with each element taken out', 10000, (n) =>
      TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`, 'x.without(i)')),
    new TimeCase('an array of functions, grown at its end', 20000, (n) =>
      TimeCase.#steps(n, '[]', 'x.append(f)', TimeCase.#FUNCTION)),
    new TimeCase('an array of functions, with each element changed', 10000, (n) =>
      TimeCase.#steps(n, `[${TimeCase.#list(n, () => 'f')}]`, 'x.with(i, Int)', TimeCase.#FUNCTION)),
    new TimeCase('an array with an object put on its end and taken off', 10000, (n) =>
      TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`, `x.append(f)[0..!${n}]`, TimeCase.#FUNCTION)),
    new TimeCase('an array with an object put on its start and taken off', 10000, (n) =>
      TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`, '[f, ...x][1..]', TimeCase.#FUNCTION)),
    new TimeCase('an array with an object put in at each place and taken out', 10000, (n) =>
      TimeCase.#steps(n, `[${TimeCase.#list(n, String)}]`, 'x.with(i, f).with(i, 0)', TimeCase.#FUNCTION)),
    new TimeCase('an array with an object, compared with each made of it', 4000, (n) =>
      `${TimeCase.#FUNCTION}; const x = [${TimeCase.#list(n, String)}, f]; let i = 0; let c = 0; while (i < ${n}) { if (x != x.with(i, "a")) { c += 1 }; i += 1 }; => c`),
    new TimeCase('the rest of a string of ASCII, again and again', 60000,
      (n) => TimeCase.#rests(`"${'a'.repeat(n)}"`)),
    new TimeCase('the rest of a string with one other character', 20000,
      (n) => TimeCase.#rests(`"${'a'.repeat(n)}\u{732b}"`)),
    new TimeCase('all of a string but its last, again and again', 20000,
      (n) => TimeCase.#rests(`"\u{732b}${'a'.repeat(n)}"`, '0..!x.length - 1')),
    new TimeCase('a string grown at its end', 40000,
      (n) => TimeCase.#steps(n, '"\u{732b}"', '`${x}\u{732b}`')),
    new TimeCase('a string grown by `append` and `concat`', 40000,
      (n) => TimeCase.#steps(n, '"\u{732b}"', 'x.append(#char("\u{732b}")).concat("ab")')),
    new TimeCase('a string grown at its start', 40000,
      (n) => TimeCase.#steps(n, '"\u{732b}"', '`\u{732b}${x}`')),
    new TimeCase('a string grown and indexed, by turns', 40000,
      (n) => TimeCase.#steps(n, '"\u{732b}"', '`${x}${x[i]}`')),
    new TimeCase('a stack, held as a string', 20000,
      (n) => TimeCase.#steps(n, `"${'\u{732b}'.repeat(n)}"`, '`${x}ab`[0..!x.length + 1][0..!x.length]')),
    new TimeCase('a string added to again and again, from one base', 20000, (n) =>
      `const s = "${'\u{732b}'.repeat(n)}"; let i = 0; let c = 0; while (i < ${n}) { c += \`${'${s}'}a\`.length; i += 1 }; => c`),
    new TimeCase('a string with each character changed', 20000, (n) =>
      TimeCase.#steps(n, `"${'\u{732b}'.repeat(n)}"`, '`${x[0..!i]}a${x[i + 1..]}`')),
    new TimeCase('the rest of a `blob`, again and again', 40000,
      (n) => TimeCase.#rests(`#0x[${'00'.repeat(n)}]`)),
    new TimeCase('a `blob` grown at its end', 40000,
      (n) => TimeCase.#steps(n, '#0x[]', 'x.append(1)')),
    new TimeCase('a `blob` grown at its start', 40000,
      (n) => TimeCase.#steps(n, '#0x[]', '#0x[01].concat(x)')),
    new TimeCase('a stack, held as a `blob`', 100000,
      (n) => TimeCase.#steps(n, `#0x[${'00'.repeat(n)}]`, 'x.append(1, 2)[0..!x.length + 1][0..!x.length]')),
    new TimeCase('a `blob` with each byte changed', 40000, (n) =>
      TimeCase.#steps(n, `#0x[${'00'.repeat(n)}]`, 'x[0..!i].append(1).concat(x[i + 1..])')),
    new TimeCase('`locate` with `from:`, in turn', 4000, (n) =>
      `const a = [${TimeCase.#list(n, String)}]; let i = 0; let c = 0; while (i < ${n}) { c += a.locate(i, from: i); i += 1 }; => c`),
    new TimeCase('`split`', 150000,
      (n) => `"${'a,'.repeat(n)}".split(",").length`),
    new TimeCase('`locate`', 800000,
      (n) => `"${'a'.repeat(n)}b".locate(#char("b"))`),
    new TimeCase('`locateSeq`', 400000,
      (n) => `"${'a'.repeat(n)}b".locateSeq("aaaaaaaab")`),
    new TimeCase('a string as an array', 60000,
      (n) => `("${'a\u{1f600}'.repeat(n)}" as Array).length`),
    new TimeCase('indexing a string', 15000,
      (n) => `const s = "${'a\u{1f600}'.repeat(n)}"; let i = 0; let c = 0; while (i < s.length) { if (s[i] == #char("a")) { c += 1 }; i += 1 }; => c`),

    // Modules. A loader needs something for each part of a name, and the need
    // has the whole name up to there. So the text of all the needs is in
    // proportion to the square of the size. To keep that from being most of the
    // time, the size is small, and there are several vats.
    new TimeCase('the parts of the names of modules', 50, (n) => {
      const nameOf = (part) => `${`${part}.`.repeat(n - 1)}${part}`;

      return 'import { flanCode } from core:dataFormats\n'
        + `const a = flanCode.parse("import { x } from module:${nameOf('b')}\\nexport const y = x", form: @module)\n`
        + 'const b = flanCode.parse("export const x = 1", form: @module)\n'
        + 'let i = 0\nwhile (i < 30) {\n'
        + '  const loader = vats.make().loader\n'
        + `  let ?need = loader.addModule("${nameOf('a')}", a)\n`
        + '  while (need?) {\n'
        + `    if (need[@name] == "${nameOf('b')}") { need = ?loader.addModule(need[@name], b) } else { need = ?loader.addName(need[@name], @plainDirectory) }\n`
        + '  }\n  i += 1\n}\n=> i';
    }),

    // Data formats.
    new TimeCase('FVAL1, read', 15000, (n) =>
      `import { fval1 } from core:dataFormats\n=> fval1.parse("[${TimeCase.#list(n, (i) => `{a: ${i}}`)}]").length`),
    new TimeCase('FVAL1, written', 8000, (n) =>
      `import { fval1 } from core:dataFormats\nfval1.write(stdout, [${TimeCase.#list(n, (i) => `{ a: ${i} }`)}])`),
    new TimeCase('JSON, read', 40000, (n) =>
      `import { json } from core:dataFormats\n=> json.parse("[${TimeCase.#list(n, String)}]").length`)
  ]);

  /** @type {string} What makes a function, `f`, as Flan. */
  static #FUNCTION = 'const f = fn () => 1';

  /**
   * Makes a list of items.
   *
   * @param {number} count How many.
   * @param {(i: number) => string} itemOf Function that makes one, from its
   *   index.
   * @param {string} [separator] What goes between them.
   * @returns {string} The list.
   */
  static #list(count, itemOf, separator = ', ') {
    return Array.from({ length: count }, (_unused, i) => itemOf(i))
      .join(separator);
  }

  /**
   * Makes a program which goes through a value by slicing it until nothing is
   * left.
   *
   * @param {string} value The value, as Flan.
   * @param {string} [range] What to take of `x` at each step.
   * @returns {string} The program.
   */
  static #rests(value, range = '1..') {
    return `let x = ${value}; let c = 0; while (x.length > 0) { x = x[${range}]; c += 1 }; => c`;
  }

  /**
   * Makes a program which makes one value out of the last at each of a number
   * of steps.
   *
   * @param {number} count How many steps.
   * @param {string} value The first value, as Flan.
   * @param {string} next What makes the next one, of `x`, the last one, and
   *   `i`, the number of the step, from `0`.
   * @param {?string} [before] What comes before all that, if anything.
   * @returns {string} The program.
   */
  static #steps(count, value, next, before = null) {
    const first = (before === null) ? '' : `${before}; `;

    return `${first}let x = ${value}; let i = 0; while (i < ${count}) { x = ${next}; i += 1 }; => x.length`;
  }

  static {
    Object.freeze(this);
  }
}
