import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { ErrorCatalog } from './ErrorCatalog.js';

/**
 * The reading of the manual's catalog of runtime errors from the code.
 * Node-only.
 *
 * The problems and their docs are the ones the built JS tree, `out/flan-js/`,
 * holds (so build first, with `scripts/dev-build --js`): `ProblemCatalog` and
 * `ProblemDocs`, which the library's entry point does not export, are loaded
 * from the package's own files. The lines of the docs are found in
 * `ProblemDocs.js` as `src/` has it.
 */
export class ErrorCatalogReader {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Reads the catalog.
   *
   * @param {string} projectDir The project directory.
   * @returns {Promise<ErrorCatalog>} The catalog.
   */
  static async read(projectDir) {
    const exportDir = join(projectDir,
      'out/flan-js/node_modules/@this/error/export');
    const load      = async (name) =>
      import(pathToFileURL(join(exportDir, `${name}.js`)).href);
    const { ProblemCatalog } = await load('ProblemCatalog');
    const { ProblemDocs }    = await load('ProblemDocs');

    return new ErrorCatalog(ProblemCatalog, ProblemDocs,
      readFileSync(join(projectDir, ErrorCatalog.SOURCE), 'utf-8'));
  }

  static {
    Object.freeze(this);
  }
}
