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

import { Expression, FabrivalError, FabrivalSyntaxError, Stringifier, ValueParser } from '@this/fabrival';


/** @type {string} Usage summary, for `--help`. */
const USAGE = `fvi: Fabric Value Inspector

Usage: fvi [<option> ...] [--] [<expression>]
       fvi --help
       fvi --version

Reads FabricValue text, optionally evaluates an accessor expression against
each value (default: \`value\`, the value itself), and writes each result.

Options:
  --format=simple-indented  Output in simple indented form. The default.
  --format=compact          Output in compact single-line form.
  --read=value-stream       Read a series of values. The default.
  --read=one-value          Read exactly one value.
  --read-from=<path>        Read from this file instead of stdin; \`-\` means
                            stdin. Repeatable only in value-stream mode.
  --value=<value>           Take a value from the command line instead of
                            reading any input. Repeatable.
  --                        End of options.
  --help                    Print this summary and exit.
  --version                 Print the version and exit.

Exit status: 0 on success; 1 if a value could not be read, parsed, or
evaluated; 2 for a usage error.`;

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
 * @returns {object} The parsed options: `format`, `read`, `readFrom`
 *   (array), `values` (array or `null`), and `expression` (text).
 */
function parseArgs(args) {
  const options = {
    format:     Stringifier.SIMPLE_INDENTED,
    read:       null,
    readFrom:   [],
    values:     null,
    expression: null
  };

  let doneWithOptions = false;

  for (const arg of args) {
    if (doneWithOptions || !arg.startsWith('--')) {
      if (options.expression !== null) {
        usageError('At most one expression argument is allowed.');
      }
      options.expression = arg;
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
      case 'format': {
        if (!Stringifier.FORMATS.includes(value)) {
          usageError(`Unknown format: ${value}`);
        }
        options.format = value;
        break;
      }
      case 'read': {
        if ((value !== 'value-stream') && (value !== 'one-value')) {
          usageError(`Unknown read mode: ${value}`);
        }
        options.read = value;
        break;
      }
      case 'read-from': {
        if (value === undefined) {
          usageError('`--read-from` needs a path.');
        }
        options.readFrom.push(value);
        break;
      }
      case 'value': {
        if (value === undefined) {
          usageError('`--value` needs a value.');
        }
        (options.values ??= []).push(value);
        break;
      }
      default: {
        usageError(`Unknown option: ${arg}`);
      }
    }
  }

  if (options.values !== null) {
    if (options.read !== null) {
      usageError('`--value` cannot be combined with `--read`.');
    } else if (options.readFrom.length !== 0) {
      usageError('`--value` cannot be combined with `--read-from`.');
    }
  }

  if ((options.read === 'one-value') && (options.readFrom.length > 1)) {
    usageError('`--read-from` can only be repeated with `--read=value-stream`.');
  }

  options.read       ??= 'value-stream';
  options.expression ??= 'value';

  return options;
}

/**
 * Reads all of a file, or of stdin for `-`.
 *
 * @param {string} path The path.
 * @returns {string} The contents.
 */
function readInput(path) {
  return readFileSync((path === '-') ? 0 : path, 'utf-8');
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
  const args = argv.slice(2);

  // `--help` and `--version` take precedence over everything else, including
  // otherwise-invalid arguments. Only arguments before a `--` count.
  const optionArgs = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);

  if (optionArgs.includes('--help')) {
    write(1, `${USAGE}\n`);
    exit(0);
  } else if (optionArgs.includes('--version')) {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
    write(1, `fvi ${version}\n`);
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

  // Sources to process: each is `{ name, text, oneValue }`. Each `--value` is
  // exactly one value; each file is a series, or exactly one value in
  // `--read=one-value` mode.
  const sources = [];

  if (options.values !== null) {
    options.values.forEach((text, i) => {
      sources.push({ name: `--value #${i + 1}`, text, oneValue: true });
    });
  } else {
    const paths = (options.readFrom.length === 0) ? ['-'] : options.readFrom;
    for (const path of paths) {
      sources.push({ name: (path === '-') ? 'stdin' : path, path, oneValue: (options.read === 'one-value') });
    }
  }

  for (const source of sources) {
    let text = source.text;

    if (text === undefined) {
      try {
        text = readInput(source.path);
      } catch (e) {
        write(2, `fvi: ${source.name}: ${e.message}\n`);
        exit(1);
      }
    }

    try {
      const values = source.oneValue
        ? [ValueParser.parseOne(text, source.name)]
        : ValueParser.parseStream(text, source.name);

      for (const value of values) {
        const result = expression.evaluate(value);
        write(1, `${Stringifier.stringify(result, options.format)}\n`);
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
