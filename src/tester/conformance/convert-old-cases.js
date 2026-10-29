/**
 * One-time migration of the conformance cases from the four former file
 * kinds (round trips, access files, rejects, conversions) to the unified
 * format `conformance/README.md` specifies. Usage:
 *
 *     node convert-old-cases.js --tree=<out/fabrival-js> <conformance-dir>
 *
 * Reads every case file under the directory as the former format (which
 * this tool alone still parses), writes it back in the new format, and
 * checks each written command against the reference implementation in the
 * given built tree (through `Fvi.run()`, in-process), reporting any command
 * that would not pass. The mapping:
 *
 * * A round-trip case becomes two file sections, the indented text and its
 *   compact form (as the reference writes it), and four commands: compact of
 *   indented, indented of compact, default of indented, compact of compact,
 *   each expecting the matching file.
 * * An access file becomes one `value.txt` section and one command per
 *   access line: `== <result>` writes compact and expects the result's
 *   canonical compact text; `== fvj1:<text>` writes FVJ1 and expects the
 *   text; `error` expects empty stdout, the reference's stderr, and exit 1.
 *   A `<-- fvj1` line becomes `--read-format=fvj1`.
 * * A reject becomes a `no-newline` section and a `--read=one-value`
 *   command expecting empty stdout, the reference's stderr, and exit 1.
 * * A conversion becomes a section and a command with the write format and
 *   the case's options; one with options pipes through `quote`, so that its
 *   expectation is a string literal rather than text with escapes.
 *
 * Prints how many former cases became how many commands.
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { argv, exit } from 'node:process';
import { pathToFileURL } from 'node:url';

import { CaseWriter } from './CaseWriter.js';
import { loadFiles } from './FileLoader.js';

/** @type {RegExp} Matcher for the former case file paths, with the kind. */
const OLD_PATH_REGEX =
  /^(?:.*\/)?([a-z][a-zA-Z0-9]*)\/\1-(round-trips|rejects|conversions|[0-9]+)\.txt$/;

/** The former format's parser, kept here alone. */
class OldCaseParser {
  static #ERROR_LINE_REGEX = /^error (value.*?)(?: --> (.+))?$/s;
  static #REJECT_ERROR_LINE_REGEX = /^--> error: (.+)$/s;
  static #EQUALS_LINE_REGEX = /^(value.*?) == (.+)$/s;
  static #FORMAT_LINE_REGEX = /^--> ([a-z0-9-]+)((?: --[a-z][a-z0-9-]*=[^\n]*)?)$/gm;
  static #OPTION_SPLIT_REGEX = / (?=--[a-z])/;
  static #HEADER_LINE_REGEX = /^<-- ([a-z0-9-]+)\n/;

  /**
   * Parses a former-format file.
   *
   * @param {string} path The path.
   * @param {string} text The text.
   * @returns {object} The parsed file, in the former shape.
   */
  static parseFile(path, text) {
    const match = OLD_PATH_REGEX.exec(path);

    if (!match) {
      throw new Error(`Not a former-format case file: ${path}`);
    }

    const [, area, which] = match;
    const paragraphs      = OldCaseParser.#splitParagraphs(path, text);

    switch (which) {
      case 'round-trips': {
        return { path, area, kind: 'round-trip', cases: paragraphs };
      }

      case 'rejects': {
        return OldCaseParser.#parseRejects(path, area, paragraphs);
      }

      case 'conversions': {
        return OldCaseParser.#parseConversions(path, area, paragraphs);
      }

      default: {
        return OldCaseParser.#parseAccess(path, area, paragraphs);
      }
    }
  }

  /**
   * Parses an access file.
   *
   * @param {string} path The path.
   * @param {string} area The area.
   * @param {Array<object>} paragraphs The paragraphs.
   * @returns {object} The parsed file.
   */
  static #parseAccess(path, area, paragraphs) {
    if (paragraphs.length !== 2) {
      throw new Error(
        `${path}: Expected exactly two paragraphs; got ${paragraphs.length}.`);
    }

    const [valueParagraph, rest] = paragraphs;
    const { readFormat, text: valueText } =
      OldCaseParser.#splitHeader(path, valueParagraph);
    const accesses = [];
    let   line     = rest.line;

    for (const text of rest.text.split('\n')) {
      const errorMatch  = OldCaseParser.#ERROR_LINE_REGEX.exec(text);
      const equalsMatch = OldCaseParser.#EQUALS_LINE_REGEX.exec(text);

      if (errorMatch) {
        accesses.push({ line, expr: errorMatch[1], expected: null,
          expectedFvj1: null, expectedError: errorMatch[2] ?? null });
      } else if (equalsMatch) {
        const isFvj1 = equalsMatch[2].startsWith('fvj1:');
        accesses.push({ line, expr: equalsMatch[1],
          expected: isFvj1 ? null : equalsMatch[2],
          expectedFvj1: isFvj1 ? equalsMatch[2] : null, expectedError: null });
      } else {
        throw new Error(`${path}:${line}: Not an access line: ${text}`);
      }

      line++;
    }

    return { path, area, kind: 'access', value: valueText, readFormat, accesses };
  }

  /**
   * Parses a conversions file.
   *
   * @param {string} path The path.
   * @param {string} area The area.
   * @param {Array<object>} paragraphs The paragraphs.
   * @returns {object} The parsed file.
   */
  static #parseConversions(path, area, paragraphs) {
    const cases = [];

    for (const paragraph of paragraphs) {
      const { line } = paragraph;
      const { readFormat, text } = OldCaseParser.#splitHeader(path, paragraph);
      const matches = [...text.matchAll(OldCaseParser.#FORMAT_LINE_REGEX)];

      if (matches.length !== 1) {
        throw new Error(
          `${path}:${line}: Expected exactly one \`--> <format>\` line.`);
      }

      const [match]     = matches;
      const format      = match[1];
      const options     = (match[2] === '')
        ? []
        : match[2].trim().split(OldCaseParser.#OPTION_SPLIT_REGEX);
      const source      = text.slice(0, match.index - 1);
      const rawExpected = text.slice(match.index + match[0].length + 1);
      const expected    = (options.length === 0)
        ? rawExpected
        : rawExpected.replace(/\\(.?)/g, (whole, c) => {
          if (c === 'e') {
            return '\x1b';
          } else if (c === '\\') {
            return '\\';
          }
          throw new Error(`${path}:${line}: Unknown escape: ${whole}`);
        });

      cases.push({ line, format, options, source, readFormat, expected });
    }

    return { path, area, kind: 'conversion', cases };
  }

  /**
   * Parses a rejects file.
   *
   * @param {string} path The path.
   * @param {string} area The area.
   * @param {Array<object>} paragraphs The paragraphs.
   * @returns {object} The parsed file.
   */
  static #parseRejects(path, area, paragraphs) {
    const cases = [];

    for (const paragraph of paragraphs) {
      const { line } = paragraph;
      const { readFormat, text } = OldCaseParser.#splitHeader(path, paragraph);
      const lines = text.split('\n');
      const match =
        OldCaseParser.#REJECT_ERROR_LINE_REGEX.exec(lines[lines.length - 1]);

      if (match) {
        cases.push({ line, text: lines.slice(0, -1).join('\n'), readFormat,
          expectedError: match[1] });
      } else {
        cases.push({ line, text, readFormat, expectedError: null });
      }
    }

    return { path, area, kind: 'reject', cases };
  }

  /**
   * Splits a `<-- <format>` header off a paragraph.
   *
   * @param {string} path_unused The path.
   * @param {object} paragraph The paragraph.
   * @returns {{ readFormat: string, text: string }} The format and the rest.
   */
  static #splitHeader(path_unused, paragraph) {
    const match = OldCaseParser.#HEADER_LINE_REGEX.exec(paragraph.text);

    if (!match) {
      return { readFormat: 'value-literal', text: paragraph.text };
    }

    return {
      readFormat: match[1], text: paragraph.text.slice(match[0].length)
    };
  }

  /**
   * Splits text into blank-line-separated paragraphs.
   *
   * @param {string} path The path, for errors.
   * @param {string} text The text.
   * @returns {Array<{ line: number, text: string }>} The paragraphs.
   */
  static #splitParagraphs(path, text) {
    const lines   = text.split('\n');
    const result  = [];
    let   current = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (line === '') {
        current = null;
      } else if (current) {
        current.text += `\n${line}`;
      } else {
        current = { line: i + 1, text: line };
        result.push(current);
      }
    }

    if (result.length === 0) {
      throw new Error(`${path}: No cases.`);
    }

    return result;
  }
}

/** The reference implementation, run in-process. */
class Reference {
  /** @type {object} The `Fvi` class. */
  #Fvi;

  /** @type {object} The `Utf8` class. */
  #Utf8;

  /**
   * Constructs an instance.
   *
   * @param {object} Fvi The `Fvi` class.
   * @param {object} Utf8 The `Utf8` class.
   */
  constructor(Fvi, Utf8) {
    this.#Fvi  = Fvi;
    this.#Utf8 = Utf8;
  }

  /**
   * Runs `fvi` with arguments, stdin text, and named files.
   *
   * @param {Array<string>} args The arguments.
   * @param {Uint8Array} stdin What stdin holds.
   * @param {Map<string, Uint8Array>} files The files, by name.
   * @returns {{ status: number, stdout: string, stderr: string }} The result.
   */
  run(args, stdin, files) {
    const out = [];
    const err = [];
    const input = (bytes) => {
      let at = 0;
      return {
        read: (buffer) => {
          const count = Math.min(buffer.length, bytes.length - at);
          buffer.set(bytes.subarray(at, at + count));
          at += count;
          return count;
        },
        close: () => null
      };
    };
    const status = this.#Fvi.run(args, {
      version: 'migration', isTTY: false, columns: null, env: {},
      queryBackground: () => null,
      write: (fd, text) => ((fd === 1) ? out : err).push(text),
      openSource: (path) => {
        if (path === '-') {
          return input(stdin);
        }
        const bytes = files.get(path);
        if (!bytes) {
          throw new Error(`ENOENT: no such file or directory, open '${path}'`);
        }
        return input(bytes);
      }
    });

    return { status, stdout: out.join(''), stderr: err.join('') };
  }

  /**
   * Runs a command of the new format's recognized shape: `fvi <args> <
   * <file>`, optionally `| quote`.
   *
   * @param {Array<string>} args The arguments.
   * @param {string} stdinFile The file read on stdin.
   * @param {boolean} quoted Whether to pipe through `quote`.
   * @param {Map<string, Uint8Array>} files The files.
   * @returns {{ status: number, stdout: string, stderr: string }} The result.
   */
  runCommand(args, stdinFile, quoted, files) {
    const stdin = files.get(stdinFile);

    if (!stdin) {
      throw new Error(`No such file: ${stdinFile}`);
    }

    const first = this.run(args, stdin, files);

    if (!quoted) {
      return first;
    }

    const second = this.run(['--read=one-literal-string', 'value'],
      this.#Utf8.encode(first.stdout), files);

    return {
      status: (first.status !== 0) ? first.status : second.status,
      stdout: second.stdout,
      stderr: first.stderr + second.stderr
    };
  }
}

/** Builds one new-format file, checking each command against the reference. */
class Builder {
  /** @type {CaseWriter} The writer. */
  #writer = new CaseWriter();

  /** @type {Map<string, Uint8Array>} The file sections' bytes, by name. */
  #files = new Map();

  /** @type {Array<string>} Problems found while building. */
  #problems = [];

  /** @type {number} How many commands have been written. */
  #commands = 0;

  /** @type {Reference} The reference implementation. */
  #reference;

  /** @type {string} The path being built, for problems. */
  #path;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path being built.
   * @param {Reference} reference The reference implementation.
   */
  constructor(path, reference) {
    this.#path      = path;
    this.#reference = reference;
  }

  /** @returns {number} How many commands were written. */
  get commands() {
    return this.#commands;
  }

  /** @returns {Array<string>} The problems. */
  get problems() {
    return this.#problems;
  }

  /** @returns {string} The file text. */
  get text() {
    return this.#writer.text;
  }

  /**
   * Adds a file section.
   *
   * @param {string} name The name.
   * @param {string} content The content, exactly.
   */
  file(name, content) {
    this.#writer.file(name, content);
    this.#files.set(name, new TextEncoder().encode(content));
  }

  /**
   * Adds a command, checking it against the reference.
   *
   * @param {Array<string>} args The `fvi` arguments.
   * @param {string} stdinFile The file read on stdin.
   * @param {object} expect What to expect: `stdout` (text) or
   *   `stdoutFile` (a section name), optional `stderr`, `status`, and
   *   `quoted`.
   */
  command(args, stdinFile, expect) {
    const quoted = expect.quoted ?? false;
    const text   = CaseWriter.fviCommand(args, stdinFile, quoted);
    const result =
      this.#reference.runCommand(args, stdinFile, quoted, this.#files);
    const status = expect.status ?? 0;
    const stdout = (expect.stdoutFile !== undefined)
      ? new TextDecoder().decode(this.#files.get(expect.stdoutFile))
      : expect.stdout;
    const stderr = expect.stderr ?? result.stderr;

    if ((result.status !== status) || (result.stdout !== stdout)
        || (result.stderr !== stderr)) {
      this.#problems.push(`${this.#path}: \`${text}\` would not pass: exit ${result.status}, stdout ${JSON.stringify(result.stdout)}, stderr ${JSON.stringify(result.stderr)}`);
    }

    this.#writer.command(text, {
      stdout, stdoutFile: expect.stdoutFile, stderr, status
    });
    this.#commands++;
  }
}

/**
 * Makes the read-format arguments for a former case's read format.
 *
 * @param {string} readFormat The read format.
 * @returns {Array<string>} The arguments.
 */
function readArgs(readFormat) {
  return (readFormat === 'value-literal') ? [] : [`--read-format=${readFormat}`];
}

/**
 * Converts one former-format file into the builder.
 *
 * @param {object} old The parsed former file.
 * @param {Builder} b The builder.
 * @param {Reference} reference The reference implementation.
 * @returns {number} How many former cases the file held.
 */
function convert(old, b, reference) {
  switch (old.kind) {
    case 'round-trip': {
      old.cases.forEach((c, i) => {
        const n        = i + 1;
        const indented = `${c.text}\n`;
        const compact  = reference.run(['--write-format=compact'],
          new TextEncoder().encode(indented), new Map()).stdout;

        b.file(`indented-${n}.txt`, indented);
        b.file(`compact-${n}.txt`, compact);
        b.command(['--write-format=compact'], `indented-${n}.txt`,
          { stdoutFile: `compact-${n}.txt` });
        b.command([], `compact-${n}.txt`, { stdoutFile: `indented-${n}.txt` });
        b.command([], `indented-${n}.txt`, { stdoutFile: `indented-${n}.txt` });
        b.command(['--write-format=compact'], `compact-${n}.txt`,
          { stdoutFile: `compact-${n}.txt` });
      });
      return old.cases.length;
    }

    case 'access': {
      const reading = readArgs(old.readFormat);

      b.file('value.txt', `${old.value}\n`);

      for (const a of old.accesses) {
        if (a.expectedFvj1 !== null) {
          b.command([...reading, '--write-format=fvj1', a.expr], 'value.txt',
            { stdout: `${a.expectedFvj1}\n` });
        } else if (a.expected !== null) {
          const canonical = reference.run(['--write-format=compact'],
            new TextEncoder().encode(`${a.expected}\n`), new Map());
          if (canonical.status !== 0) {
            throw new Error(`${old.path}:${a.line}: the expected result does not parse: ${a.expected}`);
          }
          b.command([...reading, '--write-format=compact', a.expr],
            'value.txt', { stdout: canonical.stdout });
        } else {
          const result = reference.runCommand([...reading, a.expr],
            'value.txt', false, new Map([['value.txt', new TextEncoder().encode(`${old.value}\n`)]]));
          if ((a.expectedError !== null)
              && !result.stderr.split('\n').includes(`fvi: stdin: ${a.expectedError}`)) {
            throw new Error(`${old.path}:${a.line}: the reference's error differs: ${result.stderr}`);
          }
          b.command([...reading, a.expr], 'value.txt',
            { stdout: '', stderr: result.stderr, status: 1 });
        }
      }
      return old.accesses.length + 1;
    }

    case 'reject': {
      old.cases.forEach((c, i) => {
        const name    = `reject-${i + 1}.txt`;
        const reading = readArgs(c.readFormat);
        const args    = ['--read=one-value', ...reading];

        b.file(name, c.text);

        const result = reference.runCommand(args, name, false,
          new Map([[name, new TextEncoder().encode(c.text)]]));
        if ((c.expectedError !== null)
            && !result.stderr.split('\n').includes(`fvi: stdin:${c.expectedError}`)) {
          throw new Error(`${old.path}:${c.line}: the reference's error differs: ${result.stderr}`);
        }
        b.command(args, name, { stdout: '', stderr: result.stderr, status: 1 });
      });
      return old.cases.length;
    }

    case 'conversion': {
      old.cases.forEach((c, i) => {
        const name   = `source-${i + 1}.txt`;
        const args   = [...readArgs(c.readFormat), `--write-format=${c.format}`, ...c.options];
        const quoted = c.options.length !== 0;

        b.file(name, `${c.source}\n`);

        if (quoted) {
          const files  = new Map([[name, new TextEncoder().encode(`${c.source}\n`)]]);
          const plain  = reference.runCommand(args, name, false, files);
          if (plain.stdout !== `${c.expected}\n`) {
            throw new Error(`${old.path}:${c.line}: the reference's output differs.`);
          }
          const result = reference.runCommand(args, name, true, files);
          b.command(args, name, { stdout: result.stdout, quoted: true });
        } else {
          b.command(args, name, { stdout: `${c.expected}\n` });
        }
      });
      return old.cases.length;
    }

    default: {
      throw new Error(`Unknown kind: ${old.kind}`);
    }
  }
}

async function main() {
  let   tree = null;
  const rest = [];

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--tree=')) {
      tree = arg.slice('--tree='.length);
    } else {
      rest.push(arg);
    }
  }

  const [dir] = rest;

  if (!(tree && dir && (rest.length === 1))) {
    console.error('Usage: node convert-old-cases.js --tree=<out/fabrival-js> <conformance-dir>');
    return 2;
  }

  const modules = join(resolve(tree), 'node_modules', '@this');
  const library = await import(pathToFileURL(join(modules, 'fabrival', 'index.js')).href);
  const fviPkg  = await import(pathToFileURL(join(modules, 'fvi', 'index.js')).href);

  library.Fabrival.init();

  const reference = new Reference(fviPkg.Fvi, library.Utf8);
  const files     =
    (await loadFiles(dir)).filter((f) => OLD_PATH_REGEX.test(f.path));
  const problems  = [];
  let   oldCases  = 0;
  let   commands  = 0;

  for (const { path, text } of files) {
    const old = OldCaseParser.parseFile(path, text);
    const b   = new Builder(path, reference);

    oldCases += convert(old, b, reference);
    commands += b.commands;
    problems.push(...b.problems);
    writeFileSync(join(dir, path), b.text);
  }

  console.log(`Converted ${files.length} file(s): ${oldCases} former case(s) became ${commands} command(s).`);
  for (const p of problems) {
    console.error(`PROBLEM: ${p}`);
  }

  return (problems.length === 0) ? 0 : 1;
}

exit(await main());
