import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs which declare a project, export modules, and import
 * from sources of every form, with small mutations of them, so that the errors
 * of both, and where they are located, are compared. Some of the programs hold
 * such a text, and parse it with `flanCode.parse()`, in each of its forms, and
 * write the AST or the error.
 */
export class ProjectGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('projects',
      'programs which declare projects and import modules, and mutations');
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
  _impl_seeded(random) {
    const program = random.chance(0.6)
      ? ProjectGenerator.#parsing(random)
      : ProjectGenerator.#textOf(random, 'program');

    return this._prot_item('any', program, CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a token, or for a run of whitespace. */
  static #TOKEN_REGEX = /\s+|\w+|"(?:[^"\\\n]|\\.)*"|=>|\.{2,3}|./gsu;

  /** @type {ReadonlyArray<string>} What may replace a token. */
  static #REPLACEMENTS = Object.freeze([
    '(', ')', '[', '{', '}', ',', ';', ':', '::', '?', '=>', '=', '.', '..',
    '...', '#', '@', '"', '\n', ' ', '//', '/* c */', '-', '0', '1.5', 'x',
    'if', 'this', 'project', 'project ', 'module', 'module ', 'import ', 'export ', 'unused ',
    'suffixes', '#ident("project")', '---\nD.\n---\n', '\u00e9'
  ]);

  /** @type {ReadonlyArray<string>} What may come before a declaration. */
  static #BEFORE = Object.freeze([
    '', '', '', '', '', '\n', '// c\n', '---\nFile.\n---\n\n',
    '---\nD.\n---\n', 'import { a } from core:base\n', '1; ', '{ ', 'export ',
    'unused ', 'const x = ', 'f(', 'project { suffixes: { ".x": @flanCode } }; '
  ]);

  /** @type {ReadonlyArray<string>} The records of declarations. */
  static #RECORDS = Object.freeze([
    '{ suffixes: { ".x": @flanCode } }', '{ "suffixes": { ".x": @flanAst } }',
    '{suffixes:{".x":@flanCode}}', '{\n  suffixes: { ".x": @flanAst } // c\n}',
    '{ suffixes: ({ ".x": (@flanCode) }) }',
    '{ suffixes: { ".\\u{1f600}": @flanCode } }',
    '{ suffixes: { ".flan": @flanCode, ".fval1": @flanAst } }',
    '{ suffixes: { "..x": @flanAst } }', '{}', '{ }', '{ suffixes: 1 }',
    '{ suffixes: @a }', '{ suffixes: void }',
    '{ suffixes: ?{ ".a": @flanAst } }',
    '{ suffixes: ["a"] }', '{ suffixes: { suffixes: "a" } }',
    '{ suffixes: #char("a") }', '{ suffixes: #a@1 {} }', '{ suffixes: hole }',
    '{ suffixes: delete }', '{ suffixes: x }', '{ suffixes: "a" + "b" }',
    '{ suffixes: `a` }', '{ suffixes: { ".x": `${1}` } }',
    '{ suffixes: fn () => 1 }', '{ suffixes: { => 1 } }',
    '{ suffixes: 1, x: 1 }', '{ z: 1, b: 2, suffixes: 1 }', '{ suffix: 1 }',
    '{ "a`b": 1, "\\n": 2, c: 3 }', '{ 0: 1 }', '{ suffixes: 1, suffixes: 2 }',
    '{ suffixes }', '{ :suffixes }', '{ ("suffixes"): 1 }', '{ ...{} }',
    '{ suffixes: 1, ...{ suffixes: 2 } }', '{ suffixes: 1, }', '{ suffixes: 1',
    '{ suffixes 1 }', '{ suffixes: 1; }', '[ "a" ]', '"a"', '(1)',
    '{ project: 1 }', '{ suffixes: x, version: 1 }',
    '{ suffixes: 1, b: x, a: { c: 1 } }', '{ b: delete, (@a): x, c: ?1 }',
    '{ a: 1, ...x }', '{ a: 1, ("b"): x }', '{ a: 1, (x): 2 }',
    '{ :a, b: 1, a: 2 }', '{ suffixes: { a: x }, "b c": 1 }',
    '{ suffixes: {} }', '{ suffixes: { flan: @flanCode } }',
    '{ suffixes: { ".b": 1, ".": 1, "./a": @x } }',
    '{ suffixes: { ".b": 1, ".a": @nope } }',
    '{ suffixes: { ".a\\"`": @"a b" } }', '{ suffixes: { ".a": "flanAst" } }',
    '{ suffixes: { ".a": @fval1 } }', '{ suffixes: { ".a": flanAst } }',
    '{ suffixes: base.Any }', '{ suffixes: this }', '{ suffixes: project }', ''
  ]);

  /** @type {ReadonlyArray<string>} The sources of imports. */
  static #SOURCES = Object.freeze([
    'project:a', 'project:a.b', 'this:a', 'this:a.b.c', 'core:base', 'core:',
    'module:a', 'module:a.b.c', 'module:', 'module:module.module', 'module',
    'module:a/b', 'module: a',
    'core:a.b', 'x:a.b', 'x:', 'project:', 'this:', 'sys:a.b', 'project:a.',
    'project:a..b', 'project:.a', 'project: a', 'project :a', 'project:a .b',
    'project:a. b', 'project:if.class.project', 'project:a.1', 'project:a.b1',
    'project:a/b', 'project:"a"', 'this:a.#ident("b")', 'project:a.b:c',
    'project:\u00e9', 'project:a.\u00e9', 'this:a.b@1', 'project:a@1.b',
    'project:a.b/c', 'core:a/b', 'project:a /b', 'project:a//b',
    'project:/a', 'project:a./b', 'this:a.b$c',
    'project', 'project:a.b.', 'this:this.this', 'project:a\n.b', 'if:a.b'
  ]);

  /** @type {ReadonlyArray<string>} Well-formed sources, none of them real. */
  static #GOOD_SOURCES = Object.freeze([
    'project:a', 'project:a.b', 'this:a', 'this:a.b.c', 'x:a.b', 'module:a.b',
    'project:if.class.project'
  ]);

  /** @type {ReadonlyArray<string>} Exports of modules, of every form. */
  static #MODULE_EXPORTS = Object.freeze([
    'export module a', 'export module if', 'export module a; export module b',
    'export module module', 'export  module /* c */ project', 'export module',
    'export module a; export module a', 'export module a.b', 'export module .',
    'export module a .b', 'export module "a"', 'export module #ident("a")',
    'export module \u00e9', 'export module a b', 'export module { a }',
    'export module a from this:a', 'export module a:', 'export module 1',
    'export\nmodule a', 'export module\na', 'export unused module a',
    '---\nD.\n---\nexport module a', 'unused export module a', 'module a',
    '{ export module a }', 'fn f() { export module a }', 'f(export module a)',
    'const x = export module a', '=> export module a', 'export module module: a'
  ]);

  /** @type {ReadonlyArray<string>} The statements after the imports. */
  static #BODIES = Object.freeze([
    '', '', 'a', 'a; n.x', '=> a', '=> [a, n.y, b]', 'export const x = a',
    'export fn f() => a', 'export unused const x = 1', 'export class C {}',
    'export let x = 1', 'export const ?x = 1', 'export unused const ?x = a',
    'export const x :: ?Int = 1', 'export let ?x', 'export a', 'export =>',
    'export final class D {}',
    'const y = 1; export const z = y', 'fn main() => a', 'exit.break()',
    '#ident("project")', 'const #ident("project") = 1; #ident("project")',
    '{ project: 1 }.project()', 'f(:project)', 'const project = 1',
    'export const x = 1\nexport fn g() => x\n=> 1',
    'project { suffixes: { ".x": @flanCode } }',
    'export module a', '1; export module a', 'module', 'const module = 1',
    '{ module: 1 }.module()', '#ident("module")', 'f(:module)',
    'project', 'project = 1', '1 + project', '[project]', 'project "a',
    'f(project { suffixes: { ".x": @flanCode } })',
    '(project\n{ suffixes: { ".x": @flanCode } })', 'project()'
  ]);

  /** @type {ReadonlyArray<string>} What may be between statements. */
  static #SEPARATORS = Object.freeze(['\n', '\n', '\n', '; ', ';\n', ' ', '']);

  /**
   * Makes a text with a declaration and imports, and may change a token of it.
   * Each part is most often a well-formed one, so that many of the texts are.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {string} form The form of program which it is most often one of, as
   *   `flanCode.parse()` names them.
   * @returns {string} The text.
   */
  static #textOf(random, form) {
    const isModule = (form === 'module');
    const parts    = [];
    const used     = [];

    /**
     * Picks a well-formed part, or any at all.
     *
     * @param {ReadonlyArray<string>} good The well-formed ones.
     * @param {ReadonlyArray<string>} any All of them.
     * @returns {string} The part.
     */
    const pick = (good, any) => random.pick(random.chance(0.85) ? good : any);
    const end  = () => pick(['\n', '; '], ProjectGenerator.#SEPARATORS);

    if (random.chance((form === 'program') ? 0.8 : 0.1)) {
      parts.push(
        pick(['', '\n', '---\nFile.\n---\n\n'], ProjectGenerator.#BEFORE),
        'project', pick([' '], ['', '\n']),
        pick(ProjectGenerator.#RECORDS.slice(0, 7), ProjectGenerator.#RECORDS),
        end());
    }

    const pushModuleExport = () => {
      if (random.chance(0.25)) {
        parts.push(pick(ProjectGenerator.#MODULE_EXPORTS.slice(0, 5),
          ProjectGenerator.#MODULE_EXPORTS), end());
      }
    };

    pushModuleExport();

    if (random.chance(0.6)) {
      parts.push('import { a } from ',
        pick(ProjectGenerator.#GOOD_SOURCES, ProjectGenerator.#SOURCES), end());
      used.push('a');
    }

    if (random.chance(0.4)) {
      parts.push('import n from ',
        pick(ProjectGenerator.#GOOD_SOURCES, ProjectGenerator.#SOURCES), end());
      used.push('n.x');
    }

    pushModuleExport();

    const all = `[${used.join(', ')}]`;

    parts.push(pick(
      isModule
        ? [
          all, `export const x = ${all}`, `export fn f() => ${all}`,
          `const y = ${all}\nexport class C { public m() => y }`
        ]
        : [all, `const y = ${all}; y`],
      ProjectGenerator.#BODIES));

    const text = parts.join('');

    if (random.chance(0.7)) {
      return text;
    }

    const tokens = text.match(ProjectGenerator.#TOKEN_REGEX) ?? [];

    if (tokens.length !== 0) {
      const at = random.below(tokens.length);

      tokens.splice(at, 1, ...random.pick([
        [],
        [tokens[at], tokens[at]],
        [random.pick(ProjectGenerator.#REPLACEMENTS)]
      ]));
    }

    return tokens.join('');
  }

  /**
   * Makes a program which parses a text.
   *
   * @param {GeneratorRandom} random The random source.
   * @returns {string} The program.
   */
  static #parsing(random) {
    const form     =
      random.pick(['program', 'topLevel', 'expression', 'module', 'module']);
    const text     = ProjectGenerator.#textOf(random, form);
    const keywords = [`form: @${form}`];

    if (random.chance(0.2)) {
      keywords.push('prelude: "import b from core:x.y"');
    }

    // Every character but the printable ones of ASCII is escaped.
    const literal = text.replace(/[^ !#-[\]-~]/gu,
      (c) => `\\u{${/** @type {number} */ (c.codePointAt(0)).toString(16)}}`);

    return [
      'import { debug, flanCode } from core:dataFormats',
      'import { messageOf } from core:errors',
      'try {',
      `  const ast = flanCode.parse("${literal}", ${keywords.join(', ')})`,
      '  debug.write(stdout, ast)',
      '  vats.make(ast)',
      '} catch (e) {',
      '  stdout.printStr(`${messageOf(e)}\\n`)',
      '}',
      ''
    ].join('\n');
  }

  static {
    Object.freeze(this);
  }
}
