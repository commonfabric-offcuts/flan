import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

/** @typedef {import('./CaseFile.js').SourceFile} SourceFile */

/**
 * Strict UTF-8 decoder, which keeps a byte-order mark as part of the text.
 */
const DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Decodes the bytes of a file.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {?string} The text, or `null` if the bytes are not valid UTF-8.
 */
function textOf(bytes) {
  try {
    return DECODER.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Reads every file under the given directory (every entry but the
 * directories), in the shape that `CaseFile.parseAll()` takes, which tells
 * the case files, and the files of their case directories, from the others.
 * Paths in the result are relative to that directory, using `/` as the
 * separator, and sorted. A file which is not valid UTF-8 has `null` as its
 * text, which is how the parser, wherever it runs, reports it as an error.
 * Node-only.
 *
 * @param {string} dir The conformance directory.
 * @returns {Promise<Array<SourceFile>>} The files.
 */
export async function loadFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const paths   = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      const full = join(entry.parentPath, entry.name);
      paths.push(relative(dir, full).split('\\').join('/'));
    }
  }

  paths.sort();

  const result = [];

  for (const path of paths) {
    result.push({ path, text: textOf(await readFile(join(dir, path))) });
  }

  return result;
}
