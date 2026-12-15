import { Import } from '@this/flan-ast';

/**
 * The command-line prelude: the imports a program given on a command line
 * (`fvi '<program>'`, `flan --eval '<program>'`) has without writing them,
 * so that a one-liner stays short. They are imports of the program's like
 * any it writes, the first of its imports: the namespace imports `base`,
 * `dataFormats`, `errors`, `implementation`, and `tty`, of `core:base`,
 * `core:dataFormats`, `core:errors`, `core:implementation`, and `core:tty`.
 * So the program may not declare one of their names again, and its AST has
 * the ones it uses. They follow the universal prelude's imports
 * (`UniversalPrelude`, the data types' classes, `Object`, and
 * `intrinsics`), which every program has, from a file or a command line,
 * and which a parse supplies itself. A program from a file (or one given
 * as an AST) has only the universal prelude. (What its vat is granted, a
 * program gets through the names it uses free, not by import: see the
 * manual's page on `vats`.)
 */
export class CommandLinePrelude {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<[string, string]>} The namespace imports of the
   * prelude, in order: each one's name and source.
   */
  static NAMESPACES = Object.freeze([
    ['base',           'core:base'],
    ['dataFormats',    'core:dataFormats'],
    ['errors',         'core:errors'],
    ['implementation', 'core:implementation'],
    ['tty',            'core:tty']
  ]);

  /**
   * @type {string} The prelude as text: its import statements, one to a
   * line, as `core:dataFormats`' `flanCode.parse()` takes a `prelude`.
   */
  static TEXT = CommandLinePrelude.NAMESPACES
    .map(([name, source]) => `import ${name} from ${source}\n`)
    .join('');

  /**
   * @type {ReadonlyArray<Import>} The prelude's imports, in order: the
   * {@link CommandLinePrelude.NAMESPACES}, as a parse of a program takes them
   * (`FlanParser`'s `prelude`); none has a span, since the program does not
   * write it.
   */
  static IMPORTS = Object.freeze(CommandLinePrelude.NAMESPACES.map(
    ([name, source]) => Import.namespaceOf(source, name)));

  static {
    Object.freeze(this);
  }
}
