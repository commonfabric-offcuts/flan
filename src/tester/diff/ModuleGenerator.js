import { ProjectModel } from '../unit/ProjectModel.js';
import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';
import { ProjectText } from './ProjectText.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */
/**
 * @typedef {{ model: ProjectModel, paths: ReadonlyMap<string, string>,
 *   exports: ReadonlyMap<string, ReadonlyArray<string>> }} Plan
 * What a project is to be, but for the mistakes in it: its model, the path of
 * the file of each module, by name, and the names of the modules which each
 * file exports, by its path. The paths are as if each file were a `.flan`.
 */

/**
 * Generator of whole projects: a program in a file, with modules of its own, in
 * files and directories, which import from each other. Most are well-formed.
 * Some have a module which is not there, or is there twice, or is not
 * well-formed, a directory of another project, a cycle, an import of a module
 * which is private or of a name which is not exported, or an error as a module
 * or the program runs. In some, the project has suffixes, and modules are ASTs.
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
    const files    = new Map();
    const base     = random.pick(ModuleGenerator.#DIRECTORIES);
    const path     = `${base}${random.pick(random.chance(0.95)
      ? ['project.flan', 'project.flan', 'project.fval1']
      : ModuleGenerator.#OTHER_PROGRAM_NAMES)}`;
    const names    = ModuleGenerator.#NAMES.filter(() => random.chance(0.6));
    const suffixes = random.chance(0.5)
      ? null
      : random.pick(ModuleGenerator.#SUFFIXES);

    // Mostly the project's directory is what is run.
    if ((base !== '') && random.chance(0.6)) {
      files.set(base, '');
    }

    const plan = ModuleGenerator.#planOf(random, names);

    files.set(path, ModuleGenerator.#programText(
      random, library, { path, suffixes }, plan, names));

    if (random.chance(0.02)) {
      files.set(`${base}project.fval1`, 'fval1:1');
    }

    // Each imports mostly from those before it, so that there is mostly no
    // cycle.
    for (const [at, name] of names.entries()) {
      if (random.chance(0.97)) {
        const others = random.chance(0.05) ? names : names.slice(0, at);

        ModuleGenerator.#addModule(
          random, library, files, { base, suffixes }, plan, name, others);
      }
    }

    // A path which begins with another file's is no path there can be.
    const paths = [...files.keys()];
    const all   = [...files].filter(([one]) =>
      !paths.some((other) => one.startsWith(`${other}/`)));

    return this._prot_item(
      'any', ProjectText.of(new Map(all)), CorpusItem.PROJECT_FORMAT);
  }

  //
  // Static members
  //

  /** @type {string} The path of the project file, in a plan. */
  static #PROJECT_FILE = 'project.flan';

  /** @type {ReadonlyArray<string>} The names of the modules there may be. */
  static #NAMES = Object.freeze([
    'a', 'a.b', 'a.c', 'a.b.c', 'b', 'c', 'if.class', 'lib.a', 'lib.b',
    'tools.x', 'tools.y', 'tools.x.y', 'p.p.x'
  ]);

  /**
   * @type {ReadonlyArray<string>} The paths there may be for the directory of
   * the project.
   */
  static #DIRECTORIES = Object.freeze(['', 'p/', 'tools/p/', 'my-tools/']);

  /**
   * @type {ReadonlyArray<string>} The names there may be for a program's file
   * which is no project's.
   */
  static #OTHER_PROGRAM_NAMES = Object.freeze([
    'a.flan', 'my-project.flan', 'project.txt'
  ]);

  /**
   * @type {ReadonlyArray<ReadonlyMap<string, string>>} The suffixes which a
   * project may have, each with the form of its files.
   */
  static #SUFFIXES = Object.freeze([
    new Map([['.flan', 'flanCode']]),
    new Map([['.flan', 'flanCode'], ['.fval1', 'flanAst']]),
    new Map([['.fval1', 'flanAst'], ['.txt', 'flanCode']]),
    new Map([['.ast.flan', 'flanAst'], ['.flan', 'flanCode'],
      ['.x', 'flanCode']]),
    new Map([['.ast', 'flanAst']])
  ]);

  /**
   * @type {ReadonlyArray<[string, string]>} The suffixes of files which may be
   * there for a project which has the one suffix by default.
   */
  static #STRAY_SUFFIXES =
    Object.freeze([['.flan', 'flanCode'], ['.fval1', 'flanAst']]);

  /**
   * @type {ReadonlyArray<string>} Texts of files which are no module's AST.
   */
  static #BAD_ASTS = Object.freeze([
    '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { statements: [] },'
      + ' moduleExports: [#core.flan.ast.ModuleExport@1 { name: @nope }] }',
    '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { statements: [] },'
      + ' span: { start: 5, length: 2 }, moduleExports: ['
      + '#core.flan.ast.ModuleExport@1 { name: @nope }] }',
    '', '1', 'export const v = 1', '#core.flan.ast.Block@1 { statements: [] }',
    '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { statements: [] },'
      + ' project: { suffixes: { ".x": @flanCode } } }',
    'fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { '
      + 'statements: [] } }',
    '#core.flan.ast.Program@1 { body: #core.flan.ast.Literal@1 { value: 1 } }',
    '#core.flan.ast.Program@1 { span: { path: "q", start: 3 }, body: '
      + '#core.flan.ast.Block@1 { statements: [#core.flan.ast.VarRef@1 { '
      + 'name: @stdout, span: { path: "z", start: 5, length: 2 } }] } }',
    '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { statements: [], '
      + 'result: #core.flan.ast.Literal@1 { value: 1 } } }',
    '#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { statements: [], '
      + 'vars: [#core.flan.ast.VarDef@1 { name: @v, opt: true, expr: '
      + '#core.flan.ast.Literal@1 { value: 1 } }] }, exports: [@v] }'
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
    'project { suffixes: { ".x": @flanCode } }', 'import { a } from core:base',
    'export module a', '{ export module a }', 'const module = 1',
    'const x = 1',
    'fn f() => 1; f = 2', 'exit.break()', 'this', 'export { a }',
    'export const v = (() => 1)', '"\u00e9\u{1f600}" + 1'
  ]);

  /**
   * @type {ReadonlyArray<string>} What there may be after an `export module`
   * which is an error, or may be.
   */
  static #ODD_MODULE_EXPORTS = Object.freeze([
    'nope', 'project', 'a', 'b', 'lib', 'x', 'tools', 'if', 'a.b', 'a; 1', '1',
    '', 'a from this:a', '#ident("a")', '\na'
  ]);

  /** @type {ReadonlyArray<string>} Imports which are errors, or may be. */
  static #ODD_IMPORTS = Object.freeze([
    'import { nope } from core:base; nope', 'import { x } from sys:options; x',
    'import { x } from cap:; x', 'import { x } from project:; x',
    'import { x } from project:not.there; x', 'import n from this:nope; n.x',
    'import { v } from this:a; v', 'import { v } from project:p; v',
    'import { v } from module:; v', 'import { v } from module:a.b; v',
    'import { v } from module:a.c; v', 'import { v } from project:lib.a; v',
    'import { v } from project:a.b.c; v', 'import { v } from module:b; v',
    'import { v } from module:project; v', 'import { v } from module:a.a; v',
    'import { v } from this:project; v', 'import { v } from project:project; v',
    'import { v } from project:project.a; v', 'import { v } from project:a.a; v',
    'import { v } from this:tools; v', 'import { v } from project:b.b.c; v',
    'import { v } from project:tools.x.x; v', 'import { v } from this:c.x; v',
    'import { v } from project:p.p; v', 'import { v } from project:p.p.p; v',
    'import { v } from project:a.not.c; v', 'import { v } from this:not.there; v',
    'import n from core:dataFormats; n.nope',
    'import { v: value } from project:a; value',
    'import { v: value, nope } from project:a; [value, nope]',
    'import n from project:b; n.nope()', 'import { v: w } from project:lib; w',
    'import { json } from core:dataFormats; json.class'
  ]);

  /**
   * Adds the files of a module: mostly one, but sometimes one more, or one with
   * a suffix which is none of the project's, or something else which there may
   * not be.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {?object} library The library, to make an AST with, or `null`.
   * @param {Map<string, string>} files Where to add them, by path.
   * @param {{ base: string, suffixes: ?ReadonlyMap<string, string> }} project
   *   The path of the project's directory, and its suffixes, if it declares
   *   any.
   * @param {Plan} plan What the project is to be.
   * @param {string} name The module's name.
   * @param {ReadonlyArray<string>} names The modules it may import from.
   */
  static #addModule(random, library, files, project, plan, name, names) {
    const { base, suffixes } = project;
    const planned     = /** @type {string} */ (plan.paths.get(name));
    const path        = `${base}${name.replaceAll('.', '/')}`;
    const isPlanned   = !random.chance(0.01);
    const isDirectory =
      (planned !== `${name.replaceAll('.', '/')}.flan`) === isPlanned;
    const file        = isDirectory ? `${path}/${name.split('.').at(-1)}` : path;
    const text        =
      ModuleGenerator.#moduleText(random, plan, planned, names);

    if (random.chance(0.01)) {
      // There may be nothing in it.
      files.set(`${file}/`, '');
    }

    if (random.chance(isDirectory ? 0.02 : 0)) {
      files.set(
        `${path}/${random.pick(['project.flan', 'project.fval1'])}`, text);
    }

    do {
      const [suffix, form] = random.chance(0.02)
        ? ['.other', 'flanCode']
        : random.pick((suffixes === null) && random.chance(0.98)
          ? [['.flan', 'flanCode']]
          : [...(suffixes ?? ModuleGenerator.#STRAY_SUFFIXES)]);

      files.set(`${file}${suffix}`, (form === 'flanAst')
        ? ModuleGenerator.#moduleAstOf(random, library, name, text)
        : text);
    } while (random.chance(0.03));
  }

  /**
   * Plans a project: which modules are directories, and which each exports,
   * most of those which it can.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {ReadonlyArray<string>} names The names of the modules.
   * @returns {Plan} The plan.
   */
  static #planOf(random, names) {
    const paths = new Map(names.map((name) => {
      const path        = name.replaceAll('.', '/');
      const isDirectory = names.some((n) => n.startsWith(`${name}.`))
        || random.chance(0.2);

      return [name,
        isDirectory ? `${path}/${name.split('.').at(-1)}.flan` : `${path}.flan`];
    }));
    /** @type {Map<string, Array<string>>} */
    const exports = new Map([[ModuleGenerator.#PROJECT_FILE, []]]);

    for (const [name, path] of paths) {
      const outer = name.split('.').slice(0, -1).join('.');
      const file  = (outer === '')
        ? ModuleGenerator.#PROJECT_FILE
        : paths.get(outer);

      // One in a directory which is no module can't be exported.
      if ((file !== undefined) && random.chance(0.8)) {
        exports.set(file, [...(exports.get(file) ?? []),
          /** @type {string} */ (name.split('.').at(-1))]);
      }

      exports.set(path, exports.get(path) ?? []);
    }

    return {
      exports,
      model: new ProjectModel(
        [ModuleGenerator.#PROJECT_FILE, ...paths.values()], exports),
      paths
    };
  }

  /**
   * Makes the exports of modules of a program or a module, mostly those which
   * are planned.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {Plan} plan What the project is to be.
   * @param {string} path The path of the file.
   * @returns {Array<string>} The statements.
   */
  static #moduleExportsOf(random, plan, path) {
    const names = [...(plan.exports.get(path) ?? [])];

    if (random.chance(0.03)) {
      names.push(random.pick(ModuleGenerator.#ODD_MODULE_EXPORTS));
    }

    return names.map((name) => `export module ${name}`);
  }

  /**
   * Makes an import from a module, mostly by a name by which it can be
   * imported, and the names by which its exports are used.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {Plan} plan What the project is to be.
   * @param {string} path The path of the file which imports it.
   * @param {string} name The module's.
   * @param {number} index Which import it is, for its names to differ.
   * @returns {?{ statement: string, uses: Array<string> }} The import, and an
   *   expression for each of the module's exports `v`, `f`, `C`, and `boom`,
   *   some of which may be left out; or `null` if there is no such name.
   */
  static #importOf(random, plan, path, name, index) {
    const { model, paths } = plan;
    const sources = [`project:${name}`];

    for (const [scheme, directory] of [
      ['module', model.moduleOf(path)],
      ['this',   path.split('/').slice(0, -1).join('/')]
    ]) {
      const start = (directory === '')
        ? ''
        : `${directory.replaceAll('/', '.')}.`;

      if (name.startsWith(start)) {
        sources.push(`${scheme}:${name.slice(start.length)}`);
      }
    }

    const good   = sources.filter(
      (source) => model.resultOf(source, path) === paths.get(name));
    const source = random.pick(random.chance(0.98) ? good : sources);

    if (source === undefined) {
      return null;
    }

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
   * @param {Plan} plan What the project is to be.
   * @param {string} path The path of its file.
   * @param {ReadonlyArray<string>} names The modules it may import from.
   * @returns {{ statements: Array<string>, uses: Array<string> }} The imports,
   *   and the exports of modules among them, and the uses.
   */
  static #importsOf(random, plan, path, names) {
    const parts = names.filter(() => random.chance(0.6)).flatMap((name, i) =>
      ModuleGenerator.#importOf(random, plan, path, name, i) ?? []);
    const statements = parts.map(({ statement }) => statement);

    for (const one of ModuleGenerator.#moduleExportsOf(random, plan, path)) {
      statements.splice(random.below(statements.length + 1), 0, one);
    }

    return {
      statements,
      uses:       parts.flatMap(({ uses }) => uses)
    };
  }

  /**
   * Makes the text of a module, which exports `v`, `f`, `C`, and `boom`,
   * mostly.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {Plan} plan What the project is to be.
   * @param {string} path The path of its file.
   * @param {ReadonlyArray<string>} names The modules it may import from.
   * @returns {string} The text.
   */
  static #moduleText(random, plan, path, names) {
    const { statements, uses } =
      ModuleGenerator.#importsOf(random, plan, path, names);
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
   * Makes the text of a module's AST.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {?object} library The library to make it with, or `null`.
   * @param {string} name The module's name.
   * @param {string} text The module's text.
   * @returns {string} The AST's text, or the module's own if it has no AST.
   */
  static #moduleAstOf(random, library, name, text) {
    if (random.chance(0.05)) {
      return random.pick(ModuleGenerator.#BAD_ASTS);
    } else if (library === null) {
      return text;
    }

    try {
      const program = library.FlanParser.parseModule(
        text, random.pick([`project:${name}`, 'elsewhere', undefined]));
      const written = library.Fval1Stringifier.stringify(program);

      // A path in a span inside it is one more which is not to be shown.
      return random.chance(0.2)
        ? written.replace(/length: \d+/u, '$&, path: "inside"')
        : `${random.pick(['', 'fval1:'])}${written}`;
    } catch {
      // It is not well-formed, so there is no AST.
      return text;
    }
  }

  /**
   * Makes the text of the program, or of its AST.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {?object} library The library, to make an AST with, or `null`.
   * @param {{ path: string, suffixes: ?ReadonlyMap<string, string> }} project
   *   The program's path, and the suffixes which it declares, if any.
   * @param {Plan} plan What the project is to be.
   * @param {ReadonlyArray<string>} names The modules it may import from.
   * @returns {string} The text.
   */
  static #programText(random, library, { path, suffixes }, plan, names) {
    const { statements, uses } = ModuleGenerator.#importsOf(
      random, plan, ModuleGenerator.#PROJECT_FILE, names);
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

    const written = [...(suffixes ?? [])].map(
      ([suffix, form]) => `"${suffix}": @${form}`);

    const text = [
      ...((suffixes === null)
        ? []
        : [`project { suffixes: { ${written.join(', ')} } }`]),
      'import { locationOf, messageOf } from core:errors',
      ...statements,
      'fn show(get) {',
      '  try { debugger.inspectTo(get(), stdout) } catch (e) {',
      '    debugger.inspectTo([e.problem, e.stack], stdout)',
      '    debugger.inspectTo([messageOf(e), ?locationOf(e)], stdout)',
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

  static {
    Object.freeze(this);
  }
}
