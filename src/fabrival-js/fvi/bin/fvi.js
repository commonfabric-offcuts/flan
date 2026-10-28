#!/usr/bin/env node
//
// The `fvi` CLI, per `docs/manual/fvi.md`. This file is only the shell-facing
// layer: argument parsing, reading input, writing output, and exit codes. All
// `FabricValue` behavior (parsing, evaluation, stringifying) is in the
// `fabrival` library.
//
// Exit codes: 0 success; 1 for a parse, evaluation, or input error; 2 for a
// usage error.

import { readFileSync, writeSync } from 'node:fs';
import { argv, exit } from 'node:process';

import {
  BaseFabricValue, Expression, Fabrival, FabrivalError, FabrivalSyntaxError,
  Fvj1Parser, Fvj1Stringifier, Stringifier, Utf8, ValueParser
} from '@this/fabrival';

import { Options } from '#p/Options';
import { Source } from '#p/Source';


/** @type {string} Usage summary, for `--help`. */
const USAGE = `fvi: Fabric Value Inspector

Usage: fvi [<option> ...] [--] [<expression>]
       fvi --help
       fvi --version

Reads FabricValue text, optionally evaluates an accessor expression against
each value (default: \`value\`, the value itself), and writes each result.

Options:
  --read-format=value-literal   Read values written in the value syntax. The
                                default.
  --read-format=fvj1            Read values in the FVJ1 encoding.
  --write-format=simple-indented
                            Write in simple indented form. The default.
  --write-format=compact    Write in compact single-line form.
  --write-format=fvj1       Write in the FVJ1 encoding.
  --read=value-stream       Read a series of values. The default.
  --read=one-value          Read exactly one value.
  --read-from=<path>        Read from this file instead of stdin; \`-\` means
                            stdin. Repeatable only in value-stream mode.
  --value=<value>           Take a value from the command line instead of
                            reading any input. Repeatable.
  --default-hash=<name>     Hash algorithm that \`.hash\` uses. Only \`fid1\`
                            is defined, and it is the default.
  --                        End of options.
  --help                    Print this summary and exit.
  --version                 Print the version and exit.

Exit status: 0 on success; 1 if a value could not be read, parsed, or
evaluated; 2 for a usage error.`;

/** @type {ReadonlyArray<string>} The read formats; the first is the default. */
const READ_FORMATS = Object.freeze(['value-literal', 'fvj1']);

/**
 * @type {ReadonlyArray<string>} The write formats: the value syntax's output
 * forms, and the FVJ1 encoding.
 */
const WRITE_FORMATS = Object.freeze([...Stringifier.FORMATS, 'fvj1']);

/**
 * Writes text to stdout or stderr, synchronously. If the reader has gone away
 * (`EPIPE`, as with `fvi ... | head`), exits quietly.
 *
 * @param {number} fd The file descriptor, `1` or `2`.
 * @param {string} text The text.
 */
function write(fd, text) {
  try {
    writeSync(fd, text);
  } catch (e) {
    if (e.code === 'EPIPE') {
      exit(0);
    }
    throw e;
  }
}

/**
 * Reports a usage error and exits with status 2.
 *
 * @param {string} message The message.
 * @returns {never} Never returns; the process exits.
 */
function usageError(message) {
  write(2, `fvi: ${message}\nTry \`fvi --help\`.\n`);
  exit(2);
}

/**
 * Parses the command line.
 *
 * @param {Array<string>} args The arguments, without the executable and
 *   script.
 * @returns {Options} The parsed options.
 */
function parseArgs(args) {
  let   readFormat  = READ_FORMATS[0];
  let   writeFormat = Stringifier.SIMPLE_INDENTED;
  let   read        = null;
  const readFrom    = [];
  let   values      = null;
  let   expression  = null;
  let   defaultHash = BaseFabricValue.DEFAULT_HASH_ALGORITHM;

  let doneWithOptions = false;

  for (const arg of args) {
    if (doneWithOptions || !arg.startsWith('--')) {
      if (expression !== null) {
        usageError('At most one expression argument is allowed.');
      }
      expression = arg;
      continue;
    }

    if (arg === '--') {
      doneWithOptions = true;
      continue;
    }

    const match = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    const name  = match?.[1];
    const value = match?.[2];

    switch (name) {
      case 'read-format': {
        if ((value === undefined) || !READ_FORMATS.includes(value)) {
          usageError(`Unknown read format: ${value}`);
        }
        readFormat = value;
        break;
      }

      case 'write-format': {
        if ((value === undefined) || !WRITE_FORMATS.includes(value)) {
          usageError(`Unknown write format: ${value}`);
        }
        writeFormat = value;
        break;
      }

      case 'read': {
        if ((value !== 'value-stream') && (value !== 'one-value')) {
          usageError(`Unknown read mode: ${value}`);
        }
        read = value;
        break;
      }

      case 'read-from': {
        if (value === undefined) {
          usageError('`--read-from` needs a path.');
        }
        readFrom.push(value);
        break;
      }

      case 'value': {
        if (value === undefined) {
          usageError('`--value` needs a value.');
        }
        (values ??= []).push(value);
        break;
      }

      case 'default-hash': {
        if ((value === undefined)
            || !BaseFabricValue.HASH_ALGORITHMS.includes(value)) {
          usageError(`Unknown hash algorithm: ${value}`);
        }
        defaultHash = value;
        break;
      }

      default: {
        usageError(`Unknown option: ${arg}`);
      }
    }
  }

  if (values !== null) {
    if (read !== null) {
      usageError('`--value` cannot be combined with `--read`.');
    } else if (readFrom.length !== 0) {
      usageError('`--value` cannot be combined with `--read-from`.');
    }
  }

  if ((read === 'one-value') && (readFrom.length > 1)) {
    usageError('`--read-from` can only be repeated with `--read=value-stream`.');
  }

  return new Options({
    readFormat,
    writeFormat,
    read:       read ?? 'value-stream',
    readFrom,
    values,
    expression: expression ?? 'value',
    defaultHash
  });
}

/**
 * Gets the text of a source: as given for a `--value` source, or read from the
 * file or stdin and decoded as UTF-8 otherwise. A read failure or an invalid
 * byte sequence is reported and exits with status 1.
 *
 * @param {Source} source The source.
 * @returns {string} The text.
 */
function textOf(source) {
  if (source.hasText) {
    return source.text;
  }

  let bytes;

  try {
    bytes = readInput(source.path);
  } catch (e) {
    write(2, `fvi: ${source.name}: ${e.message}\n`);
    return exit(1);
  }

  try {
    return Utf8.decode(bytes, source.name);
  } catch (e) {
    if (e instanceof FabrivalSyntaxError) {
      write(2, `${formatError(e, source.name)}\n`);
      return exit(1);
    }
    throw e;
  }
}

/**
 * Reads all of a file, or of stdin for `-`, as bytes.
 *
 * @param {string} path The path.
 * @returns {Uint8Array} The contents.
 */
function readInput(path) {
  return readFileSync((path === '-') ? 0 : path);
}

/**
 * Gets the version of this program: the one baked in by a standalone build
 * (`FVI_VERSION`, which `src/tester/build/build-sea.js` defines when it
 * bundles this file), or else the one in the package manifest beside this
 * file.
 *
 * @returns {string} The version.
 */
function versionOf() {
  if (typeof FVI_VERSION === 'string') {
    return FVI_VERSION;
  }

  const manifestUrl = new URL('../package.json', import.meta.url);

  return JSON.parse(readFileSync(manifestUrl, 'utf-8')).version;
}

/**
 * Formats an error from the library for stderr.
 *
 * @param {FabrivalError} error The error.
 * @param {string} source Description of the input source.
 * @returns {string} The message line.
 */
function formatError(error, source) {
  // A syntax error's message already carries its location, source included.
  return (error instanceof FabrivalSyntaxError)
    ? `fvi: ${error.message}`
    : `fvi: ${source}: ${error.message}`;
}

/**
 * Main entry point.
 */
function main() {
  Fabrival.init();

  const args = argv.slice(2);

  // `--help` and `--version` take precedence over everything else, including
  // otherwise-invalid arguments. Only arguments before a `--` count.
  const optionArgs = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);

  if (optionArgs.includes('--help')) {
    write(1, `${USAGE}\n`);
    exit(0);
  } else if (optionArgs.includes('--version')) {
    write(1, `fvi ${versionOf()}\n`);
    exit(0);
  }

  const options = parseArgs(args);
  let   expression;

  try {
    expression = Expression.parse(options.expression);
  } catch (e) {
    if (e instanceof FabrivalError) {
      usageError(`Invalid expression: ${e.message}`);
    }
    throw e;
  }

  // Sources to process. Each `--value` is exactly one value; each file is a
  // series, or exactly one value in `--read=one-value` mode.
  const sources = (options.values !== null)
    ? options.values.map((text, i) => Source.forValue(i + 1, text))
    : ((options.readFrom.length === 0) ? ['-'] : options.readFrom)
      .map((path) => Source.forPath(path, options.read === 'one-value'));

  for (const source of sources) {
    const text = textOf(source);

    try {
      const parser = (options.readFormat === 'fvj1') ? Fvj1Parser : ValueParser;
      const values = source.oneValue
        ? [parser.parseOne(text, source.name)]
        : parser.parseStream(text, source.name);

      for (const value of values) {
        const result = expression.evaluate(value, {
          defaultHashAlgorithm: options.defaultHash
        });
        const output = (options.writeFormat === 'fvj1')
          ? Fvj1Stringifier.stringify(result)
          : Stringifier.stringify(result, options.writeFormat);
        write(1, `${output}\n`);
      }
    } catch (e) {
      if (e instanceof FabrivalError) {
        write(2, `${formatError(e, source.name)}\n`);
        exit(1);
      }
      throw e;
    }
  }

  exit(0);
}

main();
