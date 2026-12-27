import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProjectText } from './ProjectText.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of whole projects: a program in a file, with modules of its own,
 * which import from each other. Most are well-formed. Some have a module which
 * is not there, or is not well-formed, a cycle, an import of a name which is
 * not exported, or an error as a module or the program runs.
 */
export class ModuleGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('modules', 'projects of a program and modules of its own');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return [];
  }

  /** @override */
  _impl_seeded(random, library) {
    const files = new Map();
    const path  = random.pick(ModuleGenerator.#PROGRAM_PATHS);
    const root  = random.pick(ModuleGenerator.#ROOTS.get(path));
    const base  = ModuleGenerator.#resolved(path, root);
    const names = ModuleGenerator.#NAMES.filter(() => random.chance(0.6));

    files.set(path,
      ModuleGenerator.#programText(random, library, path, root, names));

    // Each imports mostly from those before it, so that there is mostly no
    // cycle.
    for (const [at, name] of names.entries()) {
      if (random.chance(0.97)) {
        const others = random.chance(0.05) ? names : names.slice(0, at);
        const file   = `${base}${name.replaceAll('.', '/')}.flan`;

        files.set(file, ModuleGenerator.#moduleText(random, name, others));
      }
    }

    return this._prot_item(
      'any', ProjectText.of(files), CorpusItem.PROJECT_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The names of the modules there may be. */
  static #NAMES = Object.freeze([
    'a', 'a.b', 'a.c', 'a.b.c', 'b', 'c', 'if.class', 'lib.a', 'lib.b',
    'tools.x', 'tools.y', 'tools.x.y', 'p.x'
  ]);

  /** @type {ReadonlyArray<string>} The paths there may be for the program. */
  static #PROGRAM_PATHS = Object.freeze([
    'p.flan', 'tools/gen.flan', 'tools/gen.flan', 'tools/gen.txt',
    'tools/my-p.flan'
  ]);

  /**
   * @type {ReadonlyMap<string, ReadonlyArray<string>>} The roots which a
   * program may declare, by its path. None is a directory outside that of the
   * run which is there, since the name of that one varies.
   */
  static #ROOTS = new Map([
    ['p.flan',          ['.', '.', './', 'lib', './lib/..', '/x', '']],
    ['tools/gen.flan',  ['..', '..', '../', '.', '../lib', '../tools/..']],
    ['tools/gen.txt',   ['..', '../.', '../lib/', './/..']],
    ['tools/my-p.flan', ['..', '.']]
  ]);

  /**
   * @type {ReadonlyArray<string>} Statements which are an error in a module,
   * most of them before it runs.
   */
  static #BAD_STATEMENTS = Object.freeze([
    'stdout.printStr("hi")', 'nope', 'const x = ', '=> 1', 'export let x = 1',
    'throw #my.Oops@1 { a: 1 }', '[1][@a]', 'export const ?none = void',
    'export unused const ?none = 1', 'export const none :: ?Int = 1',
    'const ?none = void; export const none2 = none',
    'let G = Int; G = Float; const g :: G = 1; g', 'intrinsics.exit.break(3)',
    'project { root: "." }', 'import { a } from core:base', 'const x = 1',
    'fn f() => 1; f = 2', 'exit.break()', 'this', 'export { a }',
    'export const v = (() => 1)', '"\u00e9\u{1f600}" + 1'
  ]);

  /** @type {ReadonlyArray<string>} Imports which are errors, or may be. */
  static #ODD_IMPORTS = Object.freeze([
    'import { nope } from core:base; nope', 'import { x } from sys:options; x',
    'import { x } from cap:; x', 'import { x } from project:; x',
    'import { x } from project:not.there; x', 'import n from this:nope; n.x',
    'import { v } from this:a; v', 'import { v } from project:p; v',
    'import { v } from this:gen; v', 'import { v } from project:tools.gen; v', 'import n from core:dataFormats; n.nope',
    'import { v: value } from project:a; value',
    'import { v: value, nope } from project:a; [value, nope]',
    'import n from project:b; n.nope()', 'import { v: w } from project:lib; w',
    'import { json } from core:dataFormats; json.class'
  ]);

  /**
   * Makes an import from a module, and the names by which its exports are used.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {?string} directory The name of the directory of what imports it,
   *   `''` for the root, or `null` for none.
   * @param {string} name The module's.
   * @param {number} index Which import it is, for its names to differ.
   * @returns {{ statement: string, uses: Array<string> }} The import, and an
   *   expression for each of the module's exports `v`, `f`, `C`, and `boom`,
   *   some of which may be left out.
   */
  static #importOf(random, directory, name, index) {
    const start  = (directory === '') ? '' : `${directory}.`;
    const isNear = (directory !== null) && name.startsWith(start);
    const source = (isNear && random.chance(0.5))
      ? `this:${name.slice(start.length)}`
      : `project:${name}`;

    if (random.chance(0.4)) {
      return {
        statement: `import n${index} from ${source}`,
        uses:      ['v', 'f', 'C', 'boom'].map((key) => `n${index}.${key}`)
      };
    }

    const keys = ['v', 'f', 'C', 'boom'].filter(() => random.chance(0.6));
    const used = (keys.length === 0) ? ['v'] : keys;

    return {
      statement: `import { ${
        used.map((key) => `${key}: ${key}${index}`).join(', ')} } from ${source}`,
      uses:      used.map((key) => `${key}${index}`)
    };
  }

  /**
   * Makes the imports of a program or a module, and the uses of what they
   * import.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {?string} directory The name of its directory, `''` for the root, or
   *   `null` for none.
   * @param {ReadonlyArray<string>} names The modules it may import from.
   * @returns {{ statements: Array<string>, uses: Array<string> }} The imports,
   *   and the uses.
   */
  static #importsOf(random, directory, names) {
    const parts = names.filter(() => random.chance(0.5)).map(
      (name, i) => ModuleGenerator.#importOf(random, directory, name, i));

    return {
      statements: parts.map(({ statement }) => statement),
      uses:       parts.flatMap(({ uses }) => uses)
    };
  }

  /**
   * Makes the text of a module, which exports `v`, `f`, `C`, and `boom`,
   * mostly.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {string} name Its name.
   * @param {ReadonlyArray<string>} names The modules it may import from.
   * @returns {string} The text.
   */
  static #moduleText(random, name, names) {
    const { statements, uses } =
      ModuleGenerator.#importsOf(
        random, name.split('.').slice(0, -1).join('.'), names);
    const parts = [
      `export const v = [${uses.join(', ')}]`,
      random.pick([
        'export fn f(x) => [v, x]', 'let n = 0\nexport fn f() { n += 1; return n }',
        'export const f = intrinsics.iota()', 'export fn f() => intrinsics.iota()'
      ]),
      'export class C { public m() => v }',
      'fn helper() => throw #my.Oops@1 {}\nexport fn boom() => helper()'
    ].filter((part) => part.includes('const v') || random.chance(0.97));

    if (random.chance(0.05)) {
      parts.splice(random.below(parts.length + 1), 0,
        random.pick(ModuleGenerator.#BAD_STATEMENTS));
    }

    if (random.chance(0.03)) {
      statements.push(random.pick(ModuleGenerator.#ODD_IMPORTS));
    }

    return [...statements, ...parts].join(random.pick(['\n', '\n\n', '\r\n']));
  }

  /**
   * Gets the name in its project of the program's directory.
   *
   * @param {string} path The program's path.
   * @param {string} root The root which it declares.
   * @returns {?string} The name, `''` for the root, or `null` if it has none.
   */
  static #directoryOf(path, root) {
    if (root.includes('lib')) {
      return null;
    }

    return ((path === 'p.flan') || (root === '.')) ? '' : 'tools';
  }

  /**
   * Makes the text of the program, or of its AST.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {?object} library The library, to make an AST with, or `null`.
   * @param {string} path The program's path.
   * @param {string} root The root which it declares.
   * @param {ReadonlyArray<string>} names The modules it may import from.
   * @returns {string} The text.
   */
  static #programText(random, library, path, root, names) {
    const own = ModuleGenerator.#directoryOf(path, root);
    const { statements, uses } =
      ModuleGenerator.#importsOf(random, own, names);
    const calls = uses.map((use) => random.pick([
      `debugger.inspectTo(${use}, stdout)`, `debugger.inspectTo([${use}], stdout)`,
      `show(fn () => ${use}())`, `show(fn () => ${use}(1))`,
      `show(fn () => new ${use}().m())`, `show(fn () => ${use})`
    ]));

    if (random.chance(0.1)) {
      statements.push(random.pick(ModuleGenerator.#ODD_IMPORTS));
    }

    if (random.chance(0.3) && (uses.length !== 0)) {
      calls.push(`${random.pick(uses)}()`);
    }

    const text = [
      ...(random.chance(0.95) ? [`project { root: ${JSON.stringify(root)} }`] : []),
      ...statements,
      'fn show(get) {',
      '  try { debugger.inspectTo(get(), stdout) } catch (e) {',
      '    debugger.inspectTo([e.problem, e.stack], stdout)',
      '  }',
      '}',
      'show(fn () => intrinsics.iota())',
      ...calls
    ].join('\n');

    if ((library !== null) && random.chance(0.15)) {
      try {
        const program = library.FlanParser.parseProgram(text, path);

        return `fval1:\n${library.Fval1Stringifier.stringify(program)}\n`;
      } catch {
        // It is not well-formed, so there is no AST.
      }
    }

    return text;
  }

  /**
   * Gets the path which a root is, from the program's, with a `/` after it, or
   * nothing for the directory of the run.
   *
   * @param {string} path The program's path.
   * @param {string} root The root.
   * @returns {string} The path.
   */
  static #resolved(path, root) {
    const parts = path.split('/').slice(0, -1);

    for (const part of root.split('/')) {
      if (part === '..') {
        parts.pop();
      } else if ((part !== '') && (part !== '.')) {
        parts.push(part);
      }
    }

    return parts.map((part) => `${part}/`).join('');
  }

  static {
    Object.freeze(this);
  }
}
