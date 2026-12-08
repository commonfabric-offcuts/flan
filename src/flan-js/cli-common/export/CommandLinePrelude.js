import { Import, Vat } from '@this/flan';

/** @typedef {import('@this/flan').ImportSources} ImportSources */

/**
 * The command-line prelude: the imports a program given on a command line
 * (`fvi '<program>'`, `flan --eval '<program>'`) has without writing them,
 * so that a one-liner stays short. They are imports of the program's like
 * any it writes, the first of its imports: an import of every name the
 * vat's `cap:` binds; of `intrinsics` from `core:intrinsics`; and the
 * namespace imports `base`, `dataFormats`, `errors`, `implementation`, and
 * `tty`, of `core:base`, `core:dataFormats`, `core:errors`,
 * `core:implementation`, and `core:tty`. So the program may not declare one
 * of their names again, and its AST has the ones it uses. They follow the
 * universal prelude's imports (`UniversalPrelude`, the data types' classes
 * and `Object`), which every program has, from a file or a command line,
 * and which a parse supplies itself. A program from a file (or one given
 * as an AST) has only the universal prelude.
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
   * Gets the prelude's imports for a host's import resolution, as a vat
   * made from it would have them (see `Vat.capNamesOf()`): the import of
   * every name the vat's `cap:` binds (none, if it binds none), the import
   * of `intrinsics`, and the {@link CommandLinePrelude.NAMESPACES}. As a
   * parse of a program takes them (`FlanParser`'s `prelude`); none has a
   * span, since the program does not write it.
   *
   * @param {ImportSources} imports The host's import resolution.
   * @returns {Array<Import>} The imports, in order.
   */
  static importsOf(imports) {
    const capNames = Vat.capNamesOf(imports);
    /** @type {Array<Import>} */
    const result   = [];

    if (capNames.length !== 0) {
      result.push(Import.of(Vat.CAP_SOURCE,
        capNames.map((name) => ({ key: name, name }))));
    }

    result.push(Import.of('core:intrinsics',
      [{ key: 'intrinsics', name: 'intrinsics' }]));

    for (const [name, source] of CommandLinePrelude.NAMESPACES) {
      result.push(Import.namespaceOf(source, name));
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
