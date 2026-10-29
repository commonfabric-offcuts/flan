/**
 * Runs any `fvi` command line against the conformance cases, and reports.
 * Implementation-agnostic: this is the one judge for every `fvi` build.
 *
 *     node run-cli.js [--jobs=<n>] [--only=<text>] <conformance-dir> \
 *         <command> [<arg>...]
 *
 * `<command>` plus `<arg>`s is how to run `fvi`; the runner appends its own
 * arguments (`--read=one-value`, `--write-format=...`, and an expression)
 * and feeds the value on stdin. Every case is about exactly one value, and
 * `fvi` reads a series of values by default, hence `--read=one-value`;
 * without it, a reject case such as `1 2` would be two fine values.
 * A case that begins with a `<-- fvj1` line is fed with `--read-format=fvj1`.
 * `--only` restricts the run to files whose path contains the given text.
 * `--jobs` sets how many `fvi` processes run at once (default 8).
 *
 * What is checked, per `conformance/README.md`:
 *
 * * Round-trip case `I` (simple indented form): `--write-format=compact` of
 *   `I` must succeed, yielding `C`; `--write-format=simple-indented` of `C`
 *   must yield `I` exactly; the default format of `I` must also yield `I`;
 *   and `--write-format=compact` of `C` must yield `C`.
 * * Access file: the value must parse (checked once, as its own case). Then
 *   `value<path> == <result>` compares the compact output of evaluating the
 *   expression against the compact output of `<result>`; when `<result>`
 *   begins with `fvj1:`, it instead compares the `--write-format=fvj1`
 *   output of evaluating the expression against `<result>` exactly. `error ...`
 *   requires exit status 1. When the line states an expected message
 *   (`error value<path> --> <message>`), stderr must also contain the line
 *   `fvi: stdin: <message>`.
 * * Reject case: parsing must exit with status 1. The case text is fed
 *   exactly, with no trailing newline, so that the position of an error at
 *   the end of the input is well defined. When the case states an expected
 *   message (a final `--> error: <line>:<column>: <message>` line), stderr
 *   must also contain the line `fvi: stdin:<line>:<column>: <message>`.
 *
 * Those two stderr shapes are how `fvi` reports a language-level error read
 * from stdin: `fvi: <source>:<message>` for a syntax error (whose message
 * begins with its `<line>:<column>: `) and `fvi: <source>: <message>` for an
 * runtime error; see `docs/manual/fvi.md` and `docs/manual/language/errors.md`.
 * * Conversion case: `--write-format=<format>` of the value, with any
 *   options the case's `-->` line lists passed through verbatim, must yield
 *   the expected text exactly.
 *
 * An expected error must exit with status 1 exactly, the value-error status
 * `docs/manual/fvi.md` specifies, so that a usage error (status 2) cannot
 * pass as a conformance failure. Mind that a broken `fvi` which fails on
 * everything with status 1 still passes all the `error` and reject cases;
 * the round-trip and `==` cases are the positive controls.
 *
 * Exits 0 if every case passes, 1 if any fails, 2 on usage problems.
 */

import { spawn } from 'node:child_process';
import { argv, env, exit } from 'node:process';

import { ConformanceUtil } from './ConformanceUtil.js';
import { loadFiles } from './FileLoader.js';

/**
 * @type {ReadonlyArray<string>} Environment variables which can affect
 * whether and how `fvi` colors its output, which are removed from the
 * environment it runs in, so that the developer's terminal never leaks into
 * the suite: every case says explicitly what color it wants.
 */
const COLOR_VARIABLES =
  Object.freeze(['NO_COLOR', 'TERM', 'COLORTERM', 'COLORFGBG']);

/**
 * Makes the environment to run `fvi` in: this process's, minus the color
 * variables.
 *
 * @returns {object} The environment.
 */
function environmentForFvi() {
  const result = { ...env };

  for (const name of COLOR_VARIABLES) {
    delete result[name];
  }

  return result;
}

/**
 * Runs `fvi` once.
 *
 * @param {Array<string>} command The command line, including the extra
 *   arguments for this run.
 * @param {string} stdin What to feed on stdin.
 * @returns {Promise<{ code: ?number, stdout: string, stderr: string }>} The
 *   outcome, with `stdout` stripped of one trailing newline (if any).
 */
function runFvi(command, stdin) {
  return new Promise((resolve, reject) => {
    const [cmd, ...args] = command;
    const child = spawn(cmd, args, {
      env:   environmentForFvi(),
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const out   = [];
    const err   = [];

    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8').replace(/\n$/, ''),
        stderr: Buffer.concat(err).toString('utf8')
      });
    });

    child.stdin.on('error', () => null); // `fvi` might not read it all.
    child.stdin.end(stdin);
  });
}

/**
 * Runs `fvi` with the given extra arguments and input, and returns a failure
 * description if the result is not as expected, or `null` if it is.
 *
 * @param {object} ctx Run context: `command` and `step` label.
 * @param {Array<string>} extraArgs Arguments to append.
 * @param {string} input Value text to feed on stdin. A newline gets appended
 *   unless `want.exactInput` is set.
 * @param {object} want What to expect: `{ ok: boolean, stdout?: string,
 *   stderrLine?: string, exactInput?: boolean }`. With `stderrLine`, a failing
 *   run must have exactly that line somewhere on stderr.
 * @returns {Promise<?object>} The failure, or `null`.
 */
async function check(ctx, extraArgs, input, want) {
  const command = [...ctx.command, ...extraArgs];
  const result  = await runFvi(command, want.exactInput ? input : `${input}\n`);
  const failure = { step: ctx.step, command, input, result };

  if (want.ok) {
    if (result.code !== 0) {
      return { ...failure, problem: 'Expected success (exit 0).' };
    } else if ((want.stdout !== undefined) && (result.stdout !== want.stdout)) {
      return { ...failure, problem: 'Output differs.', expected: want.stdout };
    }
  } else if (result.code !== 1) {
    return { ...failure, problem: 'Expected a value error (exit 1).' };
  } else if ((want.stderrLine !== undefined) && !result.stderr.split('\n').includes(want.stderrLine)) {
    return { ...failure, problem: 'Error message differs (expected it as a line of stderr).', expected: want.stderrLine };
  }

  return null;
}

/**
 * Makes the `--read-format` arguments for a case's read format: none for
 * the default.
 *
 * @param {string} readFormat The read format.
 * @returns {Array<string>} The arguments.
 */
function readArgs(readFormat) {
  return (readFormat === 'value-literal') ? [] : [`--read-format=${readFormat}`];
}

/**
 * Makes the list of cases for one parsed file. Each case is
 * `{ id, run: () => Promise<?object> }`, where `run` resolves to a failure or
 * `null`.
 *
 * @param {Array<string>} command The base `fvi` command line.
 * @param {object} file The parsed file.
 * @returns {Array<object>} The cases.
 */
function casesForFile(command, file) {
  const result = [];
  const label  = (line, what) => `${file.path}:${line} (${what})`;
  const ctx    = (step) => ({ command, step });

  switch (file.kind) {
    case 'round-trip': {
      for (const { line, text } of file.cases) {
        result.push({
          id:  label(line, 'round-trip'),
          run: async () => {
            const c   = ctx('compact of indented');
            const cmd = [...command, '--write-format=compact'];
            const r   = await runFvi(cmd, `${text}\n`);

            if (r.code !== 0) {
              return { step: c.step, command: cmd, input: text,
                result: r, problem: 'Expected success (exit 0).' };
            }

            const compact = r.stdout;

            return await check(ctx('indented of compact'),
              ['--write-format=simple-indented'], compact, { ok: true, stdout: text })
              ?? await check(ctx('default format of indented'),
                [], text, { ok: true, stdout: text })
              ?? await check(ctx('compact of compact'),
                ['--write-format=compact'], compact, { ok: true, stdout: compact });
          }
        });
      }
      break;
    }

    case 'access': {
      const { value, accesses } = file;
      const reading = readArgs(file.readFormat);

      result.push({
        id:  label(value.line, 'value parses'),
        run: () => check(ctx('parse value'), [...reading, '--write-format=compact'], value.text, { ok: true })
      });

      for (const access of accesses) {
        const { line, expr, expected, expectedFvj1, expectedError } = access;

        if (expectedFvj1 !== null) {
          result.push({
            id:  label(line, `${expr} == ${expectedFvj1}`),
            run: () => check(ctx('evaluate'), [...reading, expr, '--write-format=fvj1'], value.text,
              { ok: true, stdout: expectedFvj1 })
          });
        } else if (expected === null) {
          const stderrLine = (expectedError === null) ? undefined : `fvi: stdin: ${expectedError}`;
          result.push({
            id:  label(line, `error ${expr}`),
            run: () => check(ctx('evaluate'), [...reading, expr], value.text, { ok: false, stderrLine })
          });
        } else {
          result.push({
            id:  label(line, `${expr} == ${expected}`),
            run: async () => {
              const cmd  = [...command, '--write-format=compact'];
              const want = await runFvi(cmd, `${expected}\n`);

              if (want.code !== 0) {
                return { step: 'parse expected result', command: cmd,
                  input: expected, result: want, problem: 'Expected success (exit 0).' };
              }

              return check(ctx('evaluate'), [...reading, expr, '--write-format=compact'], value.text,
                { ok: true, stdout: want.stdout });
            }
          });
        }
      }
      break;
    }

    case 'reject': {
      for (const { line, text, readFormat, expectedError } of file.cases) {
        const stderrLine = (expectedError === null) ? undefined : `fvi: stdin:${expectedError}`;
        result.push({
          id:  label(line, 'reject'),
          run: () => check(ctx('parse'), [...readArgs(readFormat), '--write-format=compact'], text,
            { ok: false, stderrLine, exactInput: true })
        });
      }
      break;
    }

    case 'conversion': {
      for (const c of file.cases) {
        const { line, format, options, source, readFormat, expected } = c;
        const args = [...readArgs(readFormat), `--write-format=${format}`, ...options];
        result.push({
          id:  label(line, `conversion to ${format}${options.map((o) => ` ${o}`).join('')}`),
          run: () => check(ctx('convert'), args, source, { ok: true, stdout: expected })
        });
      }
      break;
    }
  }

  return result;
}

/**
 * Runs cases with a concurrency limit, preserving order in the result.
 *
 * @param {Array<object>} cases The cases.
 * @param {number} jobs Maximum concurrency.
 * @returns {Promise<Array<?object>>} Per-case failures (or `null`s).
 */
async function runAll(cases, jobs) {
  const results = new Array(cases.length);
  let   next    = 0;

  async function worker() {
    while (next < cases.length) {
      const i = next++;
      try {
        results[i] = await cases[i].run();
      } catch (e) {
        results[i] = { step: 'run', command: [], input: '', problem: `Runner error: ${e.message}` };
      }
    }
  }

  await Promise.all(Array.from({ length: jobs }, worker));

  return results;
}

/**
 * Indents a block of text for the report.
 *
 * @param {string} text The text.
 * @returns {string} The indented text.
 */
function indent(text) {
  return text.replace(/^/gm, '      ');
}

/**
 * Prints one failure.
 *
 * @param {string} id The case ID.
 * @param {object} f The failure.
 */
function report(id, f) {
  const lines = [
    `FAIL ${id}`,
    `  step:    ${f.step}`,
    `  problem: ${f.problem}`,
    `  command: ${f.command.map((a) => JSON.stringify(a)).join(' ')}`,
    `  stdin:\n${indent(f.input)}`
  ];

  if (f.expected !== undefined) {
    lines.push(`  expected:\n${indent(f.expected)}`);
  }

  if (f.result) {
    lines.push(`  exit:    ${f.result.code}`);
    if (f.result.stdout !== '') {
      lines.push(`  stdout:\n${indent(f.result.stdout)}`);
    }
    if (f.result.stderr !== '') {
      lines.push(`  stderr:\n${indent(f.result.stderr.replace(/\n$/, ''))}`);
    }
  }

  console.log(lines.join('\n'));
}

async function main() {
  let   jobs = 8;
  let   only = null;
  const rest = [];

  for (const arg of argv.slice(2)) {
    if (rest.length > 0) {
      rest.push(arg);
    } else if (arg.startsWith('--jobs=')) {
      jobs = Number(arg.slice('--jobs='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else {
      rest.push(arg);
    }
  }

  const [dir, ...baseCommand] = rest;
  const command = [...baseCommand, '--read=one-value'];

  if (!(dir && (baseCommand.length > 0)
      && Number.isInteger(jobs) && (jobs > 0))) {
    console.error('Usage: run-cli.js [--jobs=<n>] [--only=<text>] <conformance-dir> <command> [<arg>...]');
    return 2;
  }

  const files = ConformanceUtil.parseAll(await loadFiles(dir))
    .filter((f) => (only === null) || f.path.includes(only));
  const cases = files.flatMap((f) => casesForFile(command, f));

  if (cases.length === 0) {
    console.error(`No conformance cases found under: ${dir}`);
    return 2;
  }

  const results = await runAll(cases, jobs);
  let   failed  = 0;

  for (const [i, failure] of results.entries()) {
    if (failure) {
      failed++;
      report(cases[i].id, failure);
    }
  }

  const passed = cases.length - failed;
  console.log(`Conformance: ${cases.length} case(s) in ${files.length} file(s); ${passed} passed, ${failed} failed.`);

  return (failed === 0) ? 0 : 1;
}

exit(await main());
