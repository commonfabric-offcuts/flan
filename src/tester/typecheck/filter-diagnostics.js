/**
 * Filters the TypeScript compiler's diagnostics for `scripts/dev-typecheck`,
 * which typechecks the JS packages from their JSDoc. Usage:
 *
 *     node filter-diagnostics.js [--update-baseline] <src-dir> \
 *         <baseline-file> <tsc-status> < <tsc-output>
 *
 * `<src-dir>` is the directory the compiler ran over (a copy of `src/`), used
 * to find the value classes; `<baseline-file>` is the ratchet (see below); and
 * `<tsc-status>` is the compiler's exit status. The script reads the compiler's
 * output from stdin.
 *
 * Policy. A diagnostic is kept, and fails the check, unless it is in a
 * suppressed category: a pattern each instance of which only an inline type
 * assertion in the source (a cast comment) or a redundant guard would fix,
 * suppressed as a whole rather than annotated at each instance. (A deliberate
 * type error in a test, such as a wrong argument passed to assert that the
 * library rejects it, is marked where it is, with `@ts-expect-error`; the
 * compiler then reports nothing there, or reports the directive itself if
 * the line has no error, which this script keeps.) Each suppressed category:
 *
 * * `dispatch`: TS2339/TS2551 "Property 'X' does not exist on type 'T'" where
 *   `T` is exactly `BaseFabricValue` and `X` is a member (getter, method,
 *   field, or static) of some value class in one of the
 *   {@link VALUE_CLASS_DIRS}. This is the `typeName`-dispatch pattern: the
 *   code has checked the type by name and then uses the subclass's members,
 *   which the compiler cannot follow; its only fix would be a cast. A
 *   property that exists on no value class is a misnamed property and is
 *   kept, and so is any property on any other type, whatever its name. Also
 *   TS2345 where an argument of type `BaseFabricValue` (exactly) is passed
 *   where a specific value class is expected, for the same reason.
 * * `nullability`: TS18046, TS18048, TS2531, TS2532, and TS2488, where a value
 *   is possibly `undefined` or `null` by the compiler's reckoning (a `catch`
 *   binding, `codePointAt()`, a regex `exec()` that always matches) but not by
 *   the code's logic; its only fix would be a redundant guard or a cast.
 *
 * Failures of the compiler. Each line which the compiler writes must be a
 * diagnostic with a place in a file, or an indented line which goes on with
 * the one before it. Its status must be 0 if it reported no diagnostic, and 1
 * or 2 if it did. Anything else (the compiler is missing, or crashed, or it
 * reports something wrong with its configuration) means that the code may not
 * have been checked. Then the script shows all of the output, writes no
 * baseline, and fails.
 *
 * Directives. The only `@ts-` comment the source may carry is
 * `// @ts-expect-error: <reason>`, in a test file, with a reason. This script
 * scans the source for comments that start with a `@ts-` directive and keeps
 * a problem for each one that is anything else, or is in any other file.
 *
 * Ratchet. The baseline file records the count of suppressed diagnostics per
 * category. A category whose count exceeds its baseline fails the check, so
 * that a new instance of a suppressed category cannot slip in unnoticed; a
 * deliberate increase is recorded with `--update-baseline`. Kept diagnostics
 * always fail.
 *
 * Exits 0 if nothing is kept and the ratchet holds, 1 otherwise, 2 on usage
 * problems.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { argv, exit, stdin } from 'node:process';

/**
 * @type {RegExp} Matcher for one diagnostic line: file, line, column, code,
 * message.
 */
const DIAGNOSTIC_REGEX =
  /^([^(\n]+)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

/**
 * @type {Array<number>} The statuses with which the compiler exits when it has
 * reported diagnostics: with no output files written, and with some.
 */
const DIAGNOSTIC_STATUSES = [1, 2];

/** @type {RegExp} Matcher for a property-not-found message: name, type. */
const PROPERTY_REGEX =
  /^Property '([^']+)' does not exist on type '(.*)'\.( Did you mean .*)?$/;

/** @type {RegExp} Matcher for an argument-type message: actual, expected. */
const ARG_REGEX =
  /^Argument of type '(.*)' is not assignable to parameter of type '([A-Za-z]+)'\.$/;

/**
 * @type {Array<string>} The export directories that hold the value classes
 * (the subclasses of `BaseFabricValue`), relative to `<src-dir>`. To be kept
 * up to date as value classes move between packages.
 */
const VALUE_CLASS_DIRS = [
  'flan-js/data-model/export',
  'flan-js/flan-ast/export',
  'flan-js/std-builtins/export',
  'flan-js/std-core/export'
];

/**
 * @type {Array<string>} The trees scanned for `@ts-` directives, relative to
 * `<src-dir>`.
 */
const DIRECTIVE_TREES = ['flan-js', 'tester'];

/**
 * @type {RegExp} Matcher for a comment line which starts with a `@ts-`
 * directive: the directive's name, and the rest of the line.
 */
const DIRECTIVE_REGEX = /^\s*(?:\/\/|\/\*+|\*)\s*@ts-([-a-z]*)(.*)$/;

/** @type {RegExp} Matcher for the path of a test file. */
const TEST_FILE_REGEX = /(^|\/)test\/[^/]+\.test\.[cm]?js$/;

/** @type {Set<string>} Codes suppressed everywhere. */
const NULLABILITY_CODES =
  new Set(['TS18046', 'TS18048', 'TS2531', 'TS2532', 'TS2488']);

/**
 * Scans the value classes for their member names and class names.
 *
 * @param {string} srcDir The source directory.
 * @returns {{ members: Set<string>, classes: Set<string> }} The names.
 */
function scanValueClasses(srcDir) {
  const members = new Set();
  const classes = new Set();
  const files   = [];

  for (const relDir of VALUE_CLASS_DIRS) {
    const dir = join(srcDir, relDir);

    for (const name of readdirSync(dir)) {
      if (name.endsWith('.js')) {
        files.push(join(dir, name));
      }
    }
  }

  for (const file of files) {
    const text = readFileSync(file, 'utf-8');

    for (const match of text.matchAll(/^export class (\w+)/gm)) {
      classes.add(match[1]);
    }

    // Getters, methods (generators included), and fields, instance or
    // static, public or private.
    const memberRegex =
      /^  (?:static )?(?:get |set |\*)?(#?[A-Za-z_]\w*)(?:\(|\s*=|;)/gm;

    for (const match of text.matchAll(memberRegex)) {
      members.add(match[1]);
    }
  }

  return { members, classes };
}

/**
 * Classifies one diagnostic.
 *
 * @param {{ file: string, code: string, message: string }} d The parsed
 *   diagnostic.
 * @param {{ members: Set<string>, classes: Set<string> }} valueClasses The
 *   value classes' names.
 * @returns {?string} The suppression category, or `null` if the diagnostic is
 *   kept.
 */
function categoryOf(d, valueClasses) {
  if (NULLABILITY_CODES.has(d.code)) {
    return 'nullability';
  }

  if ((d.code === 'TS2339') || (d.code === 'TS2551')) {
    const match = PROPERTY_REGEX.exec(d.message);

    if (match) {
      const [, name, type] = match;

      if ((type === 'BaseFabricValue') && valueClasses.members.has(name)) {
        return 'dispatch';
      }
    }
  }

  if (d.code === 'TS2345') {
    const match = ARG_REGEX.exec(d.message);

    if (match
        && (match[1] === 'BaseFabricValue')
        && valueClasses.classes.has(match[2])) {
      return 'dispatch';
    }
  }

  return null;
}

/**
 * Finds the `@ts-` directives which the source may not carry: every one but
 * `// @ts-expect-error: <reason>` in a test file.
 *
 * @param {string} srcDir The source directory.
 * @returns {Array<string>} The problems, one per directive, each as
 *   `<file>(<line>): <message>`.
 */
function directiveProblemsOf(srcDir) {
  const problems = [];

  for (const tree of DIRECTIVE_TREES) {
    const treeDir = join(srcDir, tree);
    const names   = /** @type {Array<string>} */
      (readdirSync(treeDir, { recursive: true }));

    for (const name of names.sort()) {
      if (!/\.[cm]?js$/.test(name)
          || name.split('/').includes('node_modules')) {
        continue;
      }

      const file  = `${tree}/${name}`;
      const lines = readFileSync(join(treeDir, name), 'utf-8').split('\n');

      for (let i = 0; i < lines.length; i++) {
        const match = DIRECTIVE_REGEX.exec(lines[i]);

        if (!match) {
          continue;
        }

        const [, directive, rest] = match;
        let   problem             = null;

        if (directive !== 'expect-error') {
          problem = `\`@ts-${directive}\` is not allowed.`;
        } else if (!TEST_FILE_REGEX.test(file)) {
          problem = '`@ts-expect-error` is allowed only in tests.';
        } else if (!/^: \S/.test(rest)) {
          problem = '`@ts-expect-error` needs a reason: `: <reason>`.';
        }

        if (problem !== null) {
          problems.push(`${file}(${i + 1}): ${problem}`);
        }
      }
    }
  }

  return problems;
}

/**
 * Parses the compiler's output.
 *
 * @param {string} output The output.
 * @param {number} status The compiler's exit status.
 * @returns {{ diagnostics: Array<{ file: string, code: string,
 *   message: string, line: string }>, failure: ?string }} The diagnostics, each
 *   with its line; and what shows that the compiler failed other than by
 *   reporting them, or `null` if nothing does.
 */
function parseOutput(output, status) {
  const diagnostics = [];
  const unknown     = [];

  for (const line of output.split('\n')) {
    const match = DIAGNOSTIC_REGEX.exec(line);

    if (match) {
      const [, file, , , code, message] = match;
      diagnostics.push({ file, code, message, line });
    } else if ((line !== '')
        && !(/^\s/.test(line) && (diagnostics.length !== 0))) {
      unknown.push(line);
    }
  }

  const expected = (diagnostics.length === 0) ? [0] : DIAGNOSTIC_STATUSES;
  let   failure  = null;

  if (!expected.includes(status)) {
    failure = `it exited with status ${status}, having reported `
      + `${diagnostics.length} diagnostic(s) with a place in a file`;
  } else if (unknown.length !== 0) {
    failure = `it wrote something other than diagnostics with a place in a file: ${unknown[0]}`;
  }

  return { diagnostics, failure };
}

/**
 * Reads all of stdin.
 *
 * @returns {Promise<string>} The text.
 */
async function readStdin() {
  const chunks = [];

  for await (const chunk of stdin) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * Main entry point.
 *
 * @returns {Promise<number>} The exit code.
 */
async function main() {
  const args           = argv.slice(2);
  const updateBaseline = (args[0] === '--update-baseline');

  if (updateBaseline) {
    args.shift();
  }

  const [srcDir, baselineFile, status] = args;

  if (!srcDir || !baselineFile || !/^[0-9]+$/.test(status ?? '')) {
    console.error('Usage: node filter-diagnostics.js [--update-baseline] <src-dir> <baseline-file> <tsc-status>');
    return 2;
  }

  const output                   = await readStdin();
  const { diagnostics, failure } = parseOutput(output, Number(status));

  if (failure !== null) {
    console.log(output.trimEnd());
    console.log(`Typecheck: the compiler failed: ${failure}.`);
    return 1;
  }

  const valueClasses = scanValueClasses(srcDir);
  const kept         = directiveProblemsOf(srcDir);
  const suppressed   = { dispatch: 0, nullability: 0 };

  for (const d of diagnostics) {
    const category = categoryOf(d, valueClasses);

    if (category === null) {
      kept.push(d.line);
    } else {
      suppressed[category]++;
    }
  }

  let baseline = {};

  try {
    baseline = JSON.parse(readFileSync(baselineFile, 'utf-8'));
  } catch {
    if (!updateBaseline) {
      console.error(`Cannot read baseline: ${baselineFile}`);
      return 2;
    }
  }

  if (updateBaseline) {
    writeFileSync(baselineFile, `${JSON.stringify(suppressed, null, 2)}\n`);
    baseline = suppressed;
  }

  const overBaseline = Object.entries(suppressed)
    .filter(([category, count]) => count > (baseline[category] ?? 0));

  for (const line of kept) {
    console.log(line);
  }

  const total   = Object.values(suppressed).reduce((a, b) => a + b, 0);
  const detail  = Object.entries(suppressed).map(([c, n]) => `${c} ${n}`).join(', ');
  let ratchet;

  if (overBaseline.length !== 0) {
    const over = overBaseline.map(([c, n]) => `${c} ${n} > ${baseline[c] ?? 0}`);
    ratchet = `over baseline: ${over.join(', ')}`;
  } else {
    ratchet = updateBaseline ? 'baseline updated' : 'baseline OK';
  }

  console.log(`Typecheck: ${kept.length} kept, ${total} suppressed (${detail}); ${ratchet}.`);

  if (overBaseline.length !== 0) {
    console.log('A deliberate increase is recorded with `scripts/dev-typecheck --update-baseline`.');
  }

  return ((kept.length === 0) && (overBaseline.length === 0)) ? 0 : 1;
}

exit(await main());
