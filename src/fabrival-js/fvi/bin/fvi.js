#!/usr/bin/env node
/**
 * The `fvi` CLI, per `docs/manual/fvi.md`. This file is only the shell-facing
 * layer: argument parsing, reading input, writing output, and exit codes. All
 * `FabricValue` behavior (parsing, evaluation, stringifying) is in the
 * `fabrival` library.
 *
 * Exit codes: 0 success; 1 for a parse, evaluation, or input error; 2 for a
 * usage error.
 */

import { closeSync, openSync, readFileSync, readSync, writeSync } from 'node:fs';
import { argv, env, exit, stdout } from 'node:process';

import {
  AnsiRenderer, BaseFabricValue, Expression, FabricString, Fabrival,
  FabrivalError, FabrivalSyntaxError, Fvj1Parser, Fvj1Stringifier, Palette,
  Span, Stringifier, Utf8Decoder, ValueParser
} from '@this/fabrival';

import { ColorChoice } from '#p/ColorChoice';
import { ColorMode } from '#p/ColorMode';
import { Options } from '#p/Options';
import { Source } from '#p/Source';
import { TerminalQuery } from '#p/TerminalQuery';
import { DefaultPalette } from '#x/DefaultPalette';
import { PaletteOverride } from '#x/PaletteOverride';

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
  --read=one-literal-string
                            Read the whole input as one string value.
  --read-from=<path>        Read from this file instead of stdin; \`-\` means
                            stdin. Repeatable only in value-stream mode.
  --value=<value>           Take a value from the command line instead of
                            reading any input. Repeatable.
  --default-hash=<name>     Hash algorithm that \`.hash\` uses. Only \`fid1\`
                            is defined, and it is the default.
  --tty-color=<mode>            Whether to color output: \`off\`, \`on\`, or
                            \`auto\` (the default: when stdout is a terminal),
                            optionally with a depth, as in \`on:rgb\`; the
                            depths are \`ansi16\`, \`xterm256\`, and \`rgb\`.
  --tty-color-mode=<mode>       Which default palette to color with: \`light\`,
                            \`dark\`, or \`auto\` (the default: ask the
                            terminal for its background, else \`light\`).
  --tty-color-palette=<record>  Override the colors, kind by kind, with a record
                            in the value syntax, or give one per mode as
                            \`{ light: ..., dark: ... }\`; see the manual.
  --tty-width=<columns>         Output width, for a palette which colors the
                            right margin. Default: the terminal's width when
                            stdout is a terminal, else 80.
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

/** @type {number} How many bytes to read from an input at a time. */
const READ_CHUNK_SIZE = 65536;

/**
 * @type {Int32Array} A cell to wait on, for pausing when a non-blocking input
 * has nothing to read yet.
 */
const WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

/**
 * @type {number} How long to pause, in milliseconds, the first time in a row
 * that a non-blocking input has nothing to read yet. Each further empty read
 * doubles the pause, up to {@link WAIT_MAX_MSEC}, so that a long wait is not
 * a busy loop; a successful read resets it.
 */
const WAIT_INITIAL_MSEC = 10;

/** @type {number} The longest pause between empty reads, in milliseconds. */
const WAIT_MAX_MSEC = 500;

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
  let   color        = ColorChoice.DEFAULT;
  let   colorPalette = null;
  let   colorMode    = ColorMode.AUTO;
  let   width        = null;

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
        if ((value === undefined) || !Options.READ_MODES.includes(value)) {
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

      case 'tty-color': {
        const choice = (value === undefined) ? null : ColorChoice.parse(value);
        if (choice === null) {
          usageError(`Unknown color mode: ${value}`);
        }
        color = choice;
        break;
      }

      case 'tty-color-mode': {
        if ((value === undefined) || !ColorMode.OPTION_VALUES.includes(value)) {
          usageError(`Unknown color mode: ${value}`);
        }
        colorMode = value;
        break;
      }

      case 'tty-color-palette': {
        if (value === undefined) {
          usageError('`--tty-color-palette` needs a record.');
        }
        colorPalette = parsePalette(value);
        break;
      }

      case 'tty-width': {
        if ((value === undefined) || !/^[1-9][0-9]*$/.test(value)) {
          usageError('`--tty-width` needs a positive integer.');
        }
        width = Number(value);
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

  if ((read !== null) && (read !== 'value-stream') && (readFrom.length > 1)) {
    usageError('`--read-from` can only be repeated with `--read=value-stream`.');
  }

  return new Options({
    readFormat,
    writeFormat,
    read:       read ?? 'value-stream',
    readFrom,
    values,
    expression: expression ?? 'value',
    defaultHash,
    color,
    colorPalette,
    colorMode,
    width
  });
}

/**
 * Gets the output width to render at when `--tty-width` does not say: the
 * terminal's column count when stdout is a terminal and reports one, else
 * the renderer's default.
 *
 * @param {boolean} isTTY Whether stdout is a terminal.
 * @returns {number} The width.
 */
function widthOf(isTTY) {
  const columns = isTTY ? stdout.columns : undefined;

  if ((typeof columns === 'number') && Number.isInteger(columns)
      && (columns > 0)) {
    return columns;
  }

  return AnsiRenderer.DEFAULT_WIDTH;
}

/**
 * Picks the palette to color with: the default palette for the color mode,
 * with any `--tty-color-palette` overrides laid over it. Mode `auto` asks the
 * terminal for its background color when stdout is a terminal, and judges
 * the mode from the answer; with no answer, the mode is `light`.
 *
 * @param {Options} options The options.
 * @param {boolean} isTTY Whether stdout is a terminal.
 * @returns {Palette} The palette.
 */
function paletteFor(options, isTTY) {
  let mode = options.colorMode;

  if (mode === ColorMode.AUTO) {
    const background = isTTY ? TerminalQuery.queryBackground() : null;

    mode = (background === null)
      ? ColorMode.LIGHT
      : ColorMode.modeOf(background);
  }

  const base     = DefaultPalette.forMode(mode);
  const override = options.colorPalette?.forMode(mode) ?? null;

  return (override === null) ? base : base.withOverrides(override);
}

/**
 * Parses the value of a `--tty-color-palette` option, a palette record or a
 * per-mode record. A malformed one is a usage error.
 *
 * @param {string} text The option value.
 * @returns {PaletteOverride} The override.
 */
function parsePalette(text) {
  try {
    return PaletteOverride.fromValue(ValueParser.parseOne(text));
  } catch (e) {
    if (e instanceof FabrivalError) {
      return usageError(`--tty-color-palette: ${e.message}`);
    }
    throw e;
  }
}

/**
 * Gets the text of a source, for a parser: as given for a `--value` source,
 * or, for a file or stdin, as an iterator of chunks of text, which reads and
 * decodes the input incrementally as the parser consumes it, so that each
 * value is processed as soon as it has been read. A file that cannot be
 * opened is reported here, and exits with status 1.
 *
 * @param {Source} source The source.
 * @returns {string|Iterator<string>} The text, or the chunks.
 */
function textOf(source) {
  if (source.hasText) {
    return source.text;
  }

  let fd;

  try {
    fd = (source.path === '-') ? 0 : openSync(source.path, 'r');
  } catch (e) {
    write(2, `fvi: ${source.name}: ${e.message}\n`);
    return exit(1);
  }

  return readChunks(fd, source.name);
}

/**
 * Reads an input in chunks, decoding each as UTF-8 and yielding the text,
 * until the input ends; then closes it (unless it is stdin). A read failure
 * is reported and exits with status 1; an invalid byte sequence is thrown as
 * the decoder's syntax error, for the caller to report like any other.
 *
 * @param {number} fd The open file descriptor to read.
 * @param {string} name How the input is named in error messages.
 * @yields {string} Each non-empty chunk of decoded text.
 */
function* readChunks(fd, name) {
  const decoder = new Utf8Decoder(name);
  const buffer  = new Uint8Array(READ_CHUNK_SIZE);

  try {
    for (;;) {
      const count = readSome(fd, buffer, name);

      if (count === 0) {
        break;
      }

      const text = decoder.decode(buffer.subarray(0, count));

      if (text !== '') {
        yield text;
      }
    }

    const rest = decoder.finish();

    if (rest !== '') {
      yield rest;
    }
  } finally {
    if (fd !== 0) {
      closeSync(fd);
    }
  }
}

/**
 * Reads some bytes from an input, blocking until at least one is available
 * or the input ends. A read failure is reported and exits with status 1.
 *
 * @param {number} fd The open file descriptor to read.
 * @param {Uint8Array} buffer The buffer to read into.
 * @param {string} name How the input is named in error messages.
 * @returns {number} How many bytes were read; `0` at the end of the input.
 */
function readSome(fd, buffer, name) {
  let waitMsec = WAIT_INITIAL_MSEC;

  for (;;) {
    try {
      return readSync(fd, buffer, 0, buffer.length, null);
    } catch (e) {
      switch (e.code) {
        case 'EAGAIN': {
          // A non-blocking input (as stdin can be) with nothing to read yet.
          Atomics.wait(WAIT_CELL, 0, 0, waitMsec);
          waitMsec = Math.min(waitMsec * 2, WAIT_MAX_MSEC);
          break;
        }

        case 'EOF': {
          // How some platforms report the end of a console input.
          return 0;
        }

        default: {
          write(2, `fvi: ${name}: ${e.message}\n`);
          return exit(1);
        }
      }
    }
  }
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
 * Collects a source's text, which may arrive in chunks, into one string.
 *
 * @param {string|Iterator<string>} text The text, or its chunks.
 * @returns {string} The whole text.
 */
function wholeTextOf(text) {
  if (typeof text === 'string') {
    return text;
  }

  const chunks = [];

  for (let next = text.next(); !next.done; next = text.next()) {
    chunks.push(next.value);
  }

  return chunks.join('');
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

  const options  = parseArgs(args);
  const isTTY    = Boolean(stdout.isTTY);
  const depth    = options.color.resolve({ isTTY, env });
  const renderer = (depth === null)
    ? null
    : new AnsiRenderer(depth, paletteFor(options, isTTY), {
      width: options.width ?? widthOf(isTTY)
    });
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
  // series, or exactly one value (or one literal string) in the other modes.
  const sources = (options.values !== null)
    ? options.values.map((text, i) => Source.forValue(i + 1, text))
    : ((options.readFrom.length === 0) ? ['-'] : options.readFrom)
      .map((path) => Source.forPath(path, options.read !== 'value-stream'));

  for (const source of sources) {
    const text = textOf(source);

    try {
      const parser = (options.readFormat === 'fvj1') ? Fvj1Parser : ValueParser;
      let values;

      if (options.read === 'one-literal-string') {
        values = [new FabricString(wholeTextOf(text))];
      } else if (source.oneValue) {
        values = [parser.parseOne(text, source.name)];
      } else {
        values = parser.parseStream(text, source.name);
      }

      for (const value of values) {
        const result = expression.evaluate(value, {
          defaultHashAlgorithm: options.defaultHash
        });
        const spans = (options.writeFormat === 'fvj1')
          ? Fvj1Stringifier.spans(result)
          : Stringifier.spans(result, options.writeFormat);
        const output = (renderer === null)
          ? Span.textOf(spans)
          : renderer.render(spans);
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
