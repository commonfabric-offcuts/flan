import { CommandLine } from '../conformance/CommandLine.js';
import { CorpusItem } from './CorpusItem.js';

/** @typedef {import('../conformance/CaseFile.js').CaseFile} CaseFile */
/** @typedef {import('../conformance/NamedFile.js').NamedFile} NamedFile */

/**
 * The diff tool's corpus items from a conformance suite: every file of every
 * case that holds values, in the format it is read in. A file named with a
 * value format's extension (`.fval`, `.fvj1`, `.json`, `.jsonc`) is read in
 * that format. Any other file (a `.txt` or `.flan` one, say) is read in each
 * format in which a command of its case reads it as values: on stdin
 * (`< <name>`) or by `--read-from=<name>`, with that command's `--read-format`
 * (`fval1` when it has none); a command that reads no input (`--no-read`,
 * `--read-value`), one that reads it as a `string`, and one outside the shape
 * `CommandLine` recognizes do not count. A file that no command reads as values
 * is not in the corpus. For `flan`, there are also the programs of the suite
 * ({@link SuiteCorpus.programsOf}). Runtime-neutral.
 */
export class SuiteCorpus {
  //
  // Static members
  //

  /**
   * Gets the corpus items of the given case files, in order, one per file of
   * a case and format.
   *
   * @param {ReadonlyArray<CaseFile>} caseFiles The case files.
   * @param {(file: NamedFile) => boolean} [skip] Tells which files to
   *   leave out (those whose `values` the caller could not decode, say).
   * @returns {Array<CorpusItem>} The items.
   */
  static itemsOf(caseFiles, skip = () => false) {
    const result = [];

    for (const caseFile of caseFiles) {
      const readAs = SuiteCorpus.#formatsReadByCommands(caseFile);

      for (const file of caseFile.files) {
        if (skip(file)) {
          continue;
        }

        const dot     = file.name.lastIndexOf('.');
        const byName  = (dot < 0)
          ? null
          : CorpusItem.formatOfExtension(file.name.slice(dot + 1));
        const formats = (byName === null)
          ? [...(readAs.get(file.name) ?? [])]
          : [byName];

        for (const format of formats) {
          const suffix = (byName === null) ? ` (read as ${format})` : '';
          result.push(new CorpusItem(
            `conformance ${caseFile.name}: ${file.name}${suffix}`,
            format, file.bytes));
        }
      }
    }

    return result;
  }

  /**
   * Gets the Flan programs of the given case files, in order: every `.flan`
   * file of a case, and every argument of its recognized commands which could
   * be a program, that is, which is not an option or the name of one of the
   * case's files. One which is not meant to be a program is still a text to
   * compare the tools on.
   *
   * @param {ReadonlyArray<CaseFile>} caseFiles The case files.
   * @returns {Array<CorpusItem>} The items.
   */
  static programsOf(caseFiles) {
    const result  = [];
    const encoder = new TextEncoder();

    for (const caseFile of caseFiles) {
      for (const file of caseFile.files) {
        if (file.name.endsWith('.flan')) {
          result.push(new CorpusItem(
            `conformance ${caseFile.name}: ${file.name}`,
            CorpusItem.PROGRAM_FORMAT, file.bytes));
        }
      }

      for (const command of caseFile.commands) {
        for (const arg of CommandLine.recognize(command.text)?.args ?? []) {
          if (!arg.startsWith('--') && (arg !== '-')
              && (caseFile.fileNamed(arg) === null)) {
            result.push(new CorpusItem(
              `conformance ${caseFile.path}:${command.line}`,
              CorpusItem.PROGRAM_FORMAT, encoder.encode(arg)));
          }
        }
      }
    }

    return result;
  }

  /**
   * Gets, for each of a case's files its commands read as values, the
   * formats they read it in.
   *
   * @param {CaseFile} caseFile The case file.
   * @returns {Map<string, Set<string>>} The formats, by file name.
   */
  static #formatsReadByCommands(caseFile) {
    const result = new Map();

    for (const command of caseFile.commands) {
      const line = CommandLine.recognize(command.text);

      if (line === null) {
        continue;
      }

      let   format = 'fval1';
      let   reads  = true;
      const names  = (line.stdinFile === null) ? [] : [line.stdinFile];

      for (const arg of line.args) {
        if (arg.startsWith('--read-format=')) {
          format = arg.slice('--read-format='.length).split(':')[0];
        } else if (arg.startsWith('--read-from=')) {
          names.push(arg.slice('--read-from='.length));
        } else if ((arg === '--no-read') || arg.startsWith('--read-value=')) {
          reads = false;
        }
      }

      if (!reads || !CorpusItem.FORMATS.includes(format)) {
        continue;
      }

      for (const name of names) {
        if (caseFile.fileNamed(name) === null) {
          continue;
        }

        if (!result.has(name)) {
          result.set(name, new Set());
        }

        result.get(name).add(format);
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
