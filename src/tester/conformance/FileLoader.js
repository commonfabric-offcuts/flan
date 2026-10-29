/**
 * Loads the conformance case files from disk, in the shape that
 * `CaseFile.parseAll()` takes. Node-only.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

/**
 * Reads all the case files under the given directory, and the fixture copies
 * (`.json`) kept beside them. Paths in the result are relative to that
 * directory, using `/` as the separator, and sorted.
 *
 * @param {string} dir The conformance directory.
 * @returns {Promise<Array<{ path: string, text: string }>>} The files.
 */
export async function loadFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const paths   = [];

  for (const entry of entries) {
    if (entry.isFile() && /\.(txt|json)$/.test(entry.name)) {
      const full = join(entry.parentPath, entry.name);
      paths.push(relative(dir, full).split('\\').join('/'));
    }
  }

  paths.sort();

  const result = [];

  for (const path of paths) {
    const text = await readFile(join(dir, path), 'utf8');
    result.push({ path, text });
  }

  return result;
}
