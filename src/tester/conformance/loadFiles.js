import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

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
 * text, which is how the parser, wherever it runs, reports it as an error. So
 * does an entry which is neither a file nor a directory, such as a symbolic
 * link, which we do not follow. A `.DS_Store`, which the macOS Finder leaves
 * in a directory it shows, is passed over. Node-only.
 *
 * @param {string} dir The conformance directory.
 * @returns {Promise<Array<SourceFile>>} The files.
 */
export async function loadFiles(dir) {
  const result      = [];
  const directories = [dir];

  // We go through the directories ourselves, since `readdir()`'s `recursive`
  // option follows a link to a directory.
  for (const directory of directories) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);

      if (entry.isDirectory()) {
        directories.push(full);
      } else if (entry.name !== '.DS_Store') {
        const path = relative(dir, full).split(sep).join('/');
        const text = entry.isFile() ? textOf(await readFile(full)) : null;

        result.push({ path, text });
      }
    }
  }

  return result.sort((a, b) => (a.path < b.path) ? -1 : 1);
}
