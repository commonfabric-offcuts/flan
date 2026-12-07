/**
 * Converts the `labs` project's FVJ1 conformance fixture into conformance
 * case files for this project. Usage:
 *
 *     node import-fvj1-fixture.js --fvi=<path> <fixture.json> <out-dir>
 *
 * The fixture (`fvj1-conformance.json` in `labs`, a copy of which is kept at
 * `conformance/labs/fvj1-fixture.json`) records, per case, a `text` and either
 * the `probes` that describe what decoding it yields or, as `refused`, the fact
 * that decoding it is an error; see `value-probes.md` and `fvj1-conformance.md`
 * beside the fixture in `labs`. This tool writes, into `<out-dir>` (whose name
 * is the area):
 *
 * * `<area>-<N>.txt`, one case file per `probes` entry, numbered in fixture
 *   order among those entries: the entry's `text` as a `value.fvj1` section,
 *   then commands reading the file as FVJ1, consecutive probes written in
 *   the same format joined into one command's top-level program. A fragment
 *   at a path becomes an expression writing the accessed node as FVJ1 and
 *   expecting the fragment's text (method 2 of `value-probes.md`); a special
 *   form becomes type, length, size, tag, and hole checks, as the
 *   translation table in `conformance/README.md` lays out, written compact;
 *   a hole check is a command of its own, expecting the reference's error
 *   and exit 1. Last comes the re-encode
 *   step: a command writing the value as FVJ1 and expecting `canonical`
 *   where the entry has it and `text` otherwise.
 * * `<area>-rejects.txt`: for each `refused` entry, a `reject-<N>.fvj1`
 *   section (no trailing newline) and a command reading it as one FVJ1
 *   value, expecting the reference's stderr and exit 1.
 *
 * Where the fixture notes a divergence of the `labs` implementation from the
 * format, the entry's own fields are the format's outcome and are what gets
 * written; the `divergence` block is ignored, as is `problematicAt` (this
 * project's decoder is strict). An entry with `requires` applies only to a
 * reader that meets it (`value-probes.md`, "Requirements"): one naming a size
 * past this project's stated guarantee for that measure (the floors of section
 * 12 of the format, as `fvj1.md` states) is skipped. An entry with `patches`
 * describes a value this language does not have (a symbol with no registry key)
 * and is skipped; so is one with `reencode`, whose value has no text. A
 * `refused` entry that `fvi` reads without an error is skipped only if its
 * top-level tag is a `labs` pickle type, an unknown tag here; any other such
 * entry is reported as a finding and fails the run, except one on the
 * ahead-of-spec allowance (`AHEAD_OF_SPEC` below): a `refused` entry, named
 * there with a reason, that `fvi` deliberately reads without an error because
 * it implements a rule before the `labs` specification does. Such an entry is
 * reported as `AHEAD-OF-SPEC` and skipped; one on the allowance that the
 * fixture does not have or does not mark `refused`, or that `fvi` reports an
 * error for after all, is a finding, so the allowance cannot go stale silently.
 * Likewise, the re-encode step of a probed entry is checked against the given
 * `fvi` at generation time: where the texts differ and the top-level tag is a
 * `labs` pickle type (whose state the format normalizes, as it writes `null`
 * for an `Error@1` name the text omits), the conversion is skipped with a note;
 * any other difference is a finding. Within an `Error@1` pickle, the `name`
 * probe is skipped where the wire holds `null` for the name or no name at all
 * (the fixture states the error's name even then, which this project does not
 * synthesize for an unknown tag). Every skip is listed on stderr.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { argv, exit } from 'node:process';

import { CaseWriter } from './CaseWriter.js';
import { LabsFixtures } from './LabsFixtures.js';

/** @type {Set<string>} Tags of `labs` pickle types; unknown tags here. */
const LABS_PICKLE_TAGS = new Set(
  ['Link@1', 'Map@1', 'Set@1', 'Error@1', 'Problematic@1']);

/**
 * @type {ReadonlyArray<string>} The named fields of an `Error@1` pickle,
 * which the fixture probes by name; everything else under it is an extra.
 */
const ERROR_FIELDS = Object.freeze(['type', 'name', 'message', 'stack', 'cause']);

/**
 * @type {ReadonlyMap<string, ReadonlyArray<string>>} The fields of the
 * `labs` pickle types whose fields are exactly properties of the payload
 * record, by tag, as `value-probes.md` lists them.
 */
const PAYLOAD_FIELDS = new Map([
  ['Problematic@1', Object.freeze(['tag', 'state', 'error'])],
  ['KeyPair@1',     Object.freeze(['algorithm', 'publicKey', 'privateKey'])],
  ['Unavailable@1', Object.freeze(['reason', 'errorKind', 'message'])]
]);

/**
 * @type {ReadonlyMap<string, { field: string, scale: number }>} For each size
 * measure of section 12 of the format, keyed as `requires` names it, the
 * field of `core:implementation`'s `limits[@fvj1]` holding this project's
 * guarantee for it (the floors, including the size of an integer, which this
 * project states ahead of the specification), and the factor taking that
 * field's figure to the measure's unit: `bigintBytes` is in bytes, where the
 * field `intBits` is in bits. The figures themselves are read from `fvi`
 * (see {@link guaranteesOf}), so they are the implementation's own.
 */
const GUARANTEE_FIELDS = new Map([
  ['arrayLength',     { field: 'arrayLength',      scale: 1 }],
  ['propertyCount',   { field: 'recordProperties', scale: 1 }],
  ['stringLength',    { field: 'stringLength',     scale: 1 }],
  ['bytesLength',     { field: 'blobLength',       scale: 1 }],
  ['symbolKeyLength', { field: 'symbolLength',     scale: 1 }],
  ['depth',           { field: 'nestingDepth',     scale: 1 }],
  ['bigintBytes',     { field: 'intBits',          scale: 1 / 8 }]
]);

/**
 * Gets this project's guarantees by each size measure, as {@link
 * GUARANTEE_FIELDS} names them, from what `fvi` says its implementation
 * guarantees.
 *
 * @param {string} fvi Path to `fvi`.
 * @returns {Map<string, number>} The guarantees, by measure.
 */
function guaranteesOf(fvi) {
  const entries = [...GUARANTEE_FIELDS];
  const program = '[' + entries.map(([, { field }]) =>
    `implementation.limits[@fvj1][@${field}]`
  ).join(', ') + ']';
  const result  =
    runFvi(fvi, ['--no-read', '--write-format=compact', program], '');

  if (result.status !== 0) {
    throw new Error(`Cannot get the FVJ1 guarantees from fvi: ${result.stderr}`);
  }

  const figures = JSON.parse(result.stdout);

  return new Map(entries.map(([measure, { scale }], i) =>
    [measure, figures[i] * scale]));
}

/**
 * @type {ReadonlyMap<string, string>} The ahead-of-spec allowance: `refused`
 * fixture entries, by name, that `fvi` deliberately reads without an error,
 * each with its reason, while it implements a rule before the `labs`
 * specification does. Empty while the two agree; prune an entry when the
 * specification lands.
 */
const AHEAD_OF_SPEC = new Map([
  // ['<fixture entry name>', '<reason>'],
]);

/**
 * @type {ReadonlyMap<string, string>} The behind-the-spec allowance: fixture
 * entries, by name, that state a rule of the `labs` specification which this
 * project does not implement, each with its reason. Each is skipped. Empty
 * while the two agree; prune an entry when this project implements the rule.
 */
const BEHIND_SPEC = new Map([
  // ['<fixture entry name>', '<reason>'],
]);

/** Thrown to skip a case. */
class Skip extends Error {}

/**
 * Checks an entry's `requires` against what this project supports, throwing
 * a `Skip` if the entry does not apply.
 *
 * @param {object} entry The fixture entry.
 * @param {Map<string, number>} guarantees This project's guarantees, by
 *   measure (see {@link guaranteesOf}).
 */
function checkRequires(entry, guarantees) {
  const requires = entry.requires;

  if (!requires) {
    return;
  }

  for (const [measure, figure] of Object.entries(requires)) {
    const guarantee = guarantees.get(measure);

    if (guarantee === undefined) {
      throw new Error(`${entry.name}: unknown requirement \`${measure}\``);
    } else if (figure > guarantee) {
      throw new Skip(`requires a ${measure} of ${figure}, past this project's guarantee of ${guarantee}`);
    }
  }
}

/**
 * Renders a JS string as a value-syntax string literal.
 *
 * @param {string} string The string.
 * @returns {string} The literal.
 */
function stringLiteral(string) {
  const parts = ['"'];

  for (const c of string) {
    const cp = c.codePointAt(0);

    if (c === '"') {
      parts.push('\\"');
    } else if (c === '\\') {
      parts.push('\\\\');
    } else if (c === '\n') {
      parts.push('\\n');
    } else if (c === '\r') {
      parts.push('\\r');
    } else if (c === '\t') {
      parts.push('\\t');
    } else if ((cp < 0x20) || (cp === 0x7f)
        || ((cp >= 0xd800) && (cp <= 0xdfff))) {
      parts.push(`\\u{${cp.toString(16)}}`);
    } else {
      parts.push(c);
    }
  }

  parts.push('"');
  return parts.join('');
}

/**
 * Renders a path step from the fixture as a JS string key.
 *
 * @param {*} step The step: a string, or `{ utf16: [...] }`.
 * @returns {string} The key.
 */
function keyOf(step) {
  if (typeof step === 'string') {
    return step;
  } else if (step && Array.isArray(step.utf16)) {
    return String.fromCharCode(...step.utf16);
  }

  let got = `a ${typeof step}`;

  if (step === null) {
    got = '`null`';
  } else if (Array.isArray(step)) {
    got = 'an array';
  } else if (typeof step === 'object') {
    got = 'an object with no `utf16` array';
  }

  throw new Error(`Not a key step: expected a string or \`{"utf16": [...]}\`; got ${got}.`);
}

/**
 * Looks up the JSON value at a wire path within a decoded JSON body, for the
 * few places where the converter needs the wire's shape (the key count of a
 * pickle's payload, and whether an `Error@1` name is written).
 *
 * @param {*} json The JSON body.
 * @param {Array<*>} wirePath The steps, as JSON keys or indices.
 * @returns {*} The value there.
 */
function wireAt(json, wirePath) {
  let current = json;

  for (const step of wirePath) {
    current = current[step];
  }

  return current;
}

/**
 * Translates one fixture path into an expression, given the pickle
 * tags encountered along the way (which decide how the steps under a pickle
 * map onto its payload).
 *
 * @param {Array<*>} path The fixture path.
 * @param {Map<string, string>} pickleTags Map from the JSON text of a path
 *   prefix to the pickle tag found there.
 * @returns {{ expr: string, wirePath: Array<*>, skip: ?string }} The
 *   expression, the corresponding wire path, and a reason to skip the probe
 *   (or `null`).
 */
function translatePath(path, pickleTags) {
  let expr       = 'it';
  const wirePath = [];
  let   tag      = null; // The tag of the pickle the path is inside, if any.
  let   fieldAt  = -1;   // Index of the step naming the pickle's field.

  for (let i = 0; i < path.length; i++) {
    const step   = path[i];
    const prefix = JSON.stringify(path.slice(0, i));

    if (pickleTags.has(prefix)) {
      tag     = pickleTags.get(prefix);
      fieldAt = i;
    }

    if ((tag !== null) && (i === fieldAt)) {
      const field = keyOf(step);

      switch (tag) {
        case 'Link@1': {
          if (field !== 'payload') {
            throw new Error(`Unknown Link@1 field: ${field}`);
          }
          expr += '.payload';
          break;
        }

        case 'Error@1': {
          if (field === 'extras') {
            expr += '.payload';
          } else if (ERROR_FIELDS.includes(field)) {
            expr += `.payload[${stringLiteral(field)}]`;
            wirePath.push(field);
          } else {
            throw new Error(`Unknown Error@1 field: ${field}`);
          }
          break;
        }

        case 'Problematic@1':
        case 'KeyPair@1':
        case 'Unavailable@1': {
          if (!PAYLOAD_FIELDS.get(tag).includes(field)) {
            throw new Error(`Unknown ${tag} field: ${field}`);
          }
          expr += `.payload[${stringLiteral(field)}]`;
          wirePath.push(field);
          break;
        }

        default: {
          // An unknown tag: its one field is `state`, the payload itself.
          if (field !== 'state') {
            throw new Error(`Unknown field under unknown tag ${tag}: ${field}`);
          }
          expr += '.payload';
          break;
        }
      }

      tag = null;
      continue;
    }

    if (typeof step === 'number') {
      expr += `[${step}]`;
      wirePath.push(step);
    } else {
      const key = keyOf(step);
      expr += `[${stringLiteral(key)}]`;
      wirePath.push(key);
    }
  }

  return { expr, wirePath, skip: null };
}

/**
 * Translates a `probes` entry into probe checks, each `{ expr, fvj1 }` (the
 * accessed node written as FVJ1 must be `fvj1`), `{ expr, value }` (written
 * compact, it must be the canonical form of the value text), or
 * `{ expr, error: true }` (evaluating it must fail).
 *
 * @param {object} entry The fixture entry.
 * @param {Array<string>} notes Where to append per-probe notes.
 * @returns {Array<object>} The checks.
 */
function probeChecksOf(entry, notes) {
  const json         = JSON.parse(entry.text.slice('fvj1:'.length));
  const lines        = [];
  const pickleTags   = new Map(); // Path prefix (JSON) -> tag.
  const holeTotals   = new Map(); // Array expression -> total holes.
  const arrayLengths = new Map(); // Array expression -> length.

  for (const [path, expected] of entry.probes) {
    if ((typeof expected === 'object') && expected
        && (('instance' in expected) || ('unknown' in expected))) {
      const tag = expected.instance ?? expected.unknown;
      pickleTags.set(JSON.stringify(path), tag);
    }
  }

  for (const [path, expected] of entry.probes) {
    const { expr } = translatePath(path, pickleTags);

    if (typeof expected === 'string') {
      const last      = path[path.length - 1];
      const parentKey = JSON.stringify(path.slice(0, -1));
      const inError   = (path.length >= 1)
        && (pickleTags.get(parentKey) === 'Error@1');

      if (inError && (typeof last !== 'number') && (keyOf(last) === 'name')) {
        const payloadPath = tagPrefixWire(parentKey, pickleTags);
        const wireName    = wireAt(json, [...payloadPath, 'name']);

        if ((wireName === null) || (wireName === undefined)) {
          notes.push(`${entry.name}: skipped the Error@1 \`name\` probe (wire holds no name).`);
          continue;
        }
      }

      lines.push({ expr, fvj1: expected });
      continue;
    }

    const [kind] = Object.keys(expected);
    const n      = expected[kind];

    switch (kind) {
      case 'array': {
        lines.push({ expr: `${expr}.type.string`, value: '"array"' });
        lines.push({ expr: `${expr}.length`, value: `${n}` });
        arrayLengths.set(expr, n);
        break;
      }

      case 'record': {
        const last     = path[path.length - 1];
        const field    = ((path.length === 0) || (typeof last === 'number'))
          ? null
          : keyOf(last);
        const tagOwner = (path.length === 0)
          ? null
          : pickleTags.get(JSON.stringify(path.slice(0, -1))) ?? null;
        lines.push({ expr: `${expr}.type.string`, value: '"record"' });

        if ((tagOwner === 'Error@1') && (field === 'extras')) {
          // The payload record holds the named fields as written on the wire
          // plus the extras; count its keys from the wire.
          const payloadPath = tagPrefixWire(
            JSON.stringify(path.slice(0, -1)), pickleTags);
          const payload     = wireAt(json, payloadPath);
          lines.push(
            { expr: `${expr}.size`, value: `${Object.keys(payload).length}` });
        } else {
          lines.push({ expr: `${expr}.size`, value: `${n}` });
        }
        break;
      }

      case 'holes': {
        const index     = path[path.length - 1];
        const arrayExpr = expr.slice(0, expr.lastIndexOf('['));
        const last      = index + n - 1;

        // We probe the run's ends as holes; the array's `.length` and `.size`
        // checks fix its extent (a run may be a million long).
        lines.push({ expr: `${arrayExpr}[${index}]`, error: true });
        if (last !== index) {
          lines.push({ expr: `${arrayExpr}[${last}]`, error: true });
        }

        holeTotals.set(arrayExpr, (holeTotals.get(arrayExpr) ?? 0) + n);
        break;
      }

      // `instance` is the fixture's own name for a pickle.
      case 'instance':
      case 'unknown': {
        lines.push({ expr: `${expr}.type.string`, value: '"pickle"' });
        lines.push({ expr: `${expr}.tag.string`, value: stringLiteral(n) });
        break;
      }

      default: {
        throw new Error(`Unknown special form: ${kind}`);
      }
    }
  }

  for (const [arrayExpr, holes] of holeTotals) {
    const length = arrayLengths.get(arrayExpr);

    if (length !== undefined) {
      lines.push({ expr: `${arrayExpr}.size`, value: `${length - holes}` });
    }
  }

  return lines;
}

/**
 * Gets the wire path of the payload of the pickle at the given probe path
 * prefix: the steps to the tagged object, then its one tag key.
 *
 * @param {string} prefixJson The probe path prefix, as JSON.
 * @param {Map<string, string>} pickleTags The pickle tags by prefix.
 * @returns {Array<*>} The wire path to the payload.
 */
function tagPrefixWire(prefixJson, pickleTags) {
  const prefix = JSON.parse(prefixJson);
  const tag    = pickleTags.get(prefixJson);
  const inner  = translatePath(prefix, pickleTags).wirePath;

  return [...inner, `/${tag}`];
}

/**
 * Gets the top-level tag of an encoded text, if it is a single tagged object.
 *
 * @param {string} text The text, prefix included.
 * @returns {?string} The tag, or `null`.
 */
function topLevelTag(text) {
  const match = /^fvj1:\s*\{\s*"\/([^"]+)"/.exec(text);
  return match ? match[1] : null;
}

/**
 * Runs `fvi` with arguments and stdin.
 *
 * @param {string} fvi Path to `fvi`.
 * @param {Array<string>} args The arguments.
 * @param {string} input What stdin holds.
 * @returns {{ status: ?number, stdout: string, stderr: string }} The result.
 */
function runFvi(fvi, args, input) {
  const result = spawnSync(fvi, args, { input, encoding: 'utf-8' });

  if (result.error) {
    throw result.error;
  }

  return {
    status: result.status, stdout: result.stdout, stderr: result.stderr
  };
}

/**
 * Runs `fvi` on a text whose reading must be an error, and returns its stderr.
 *
 * @param {string} fvi Path to `fvi`.
 * @param {string} text The FVJ1 text.
 * @returns {?string} The stderr, or `null` if `fvi` accepted the text.
 */
function errorOutputOf(fvi, text) {
  const result = runFvi(fvi,
    ['--read-format=fvj1:whole-file', '--write-format=compact'], text);

  if (result.status === 0) {
    return null;
  } else if (!result.stderr.startsWith('stdin:')) {
    throw new Error(`fvi failed without a syntax error line:\n${result.stderr}`);
  }

  return result.stderr;
}

/**
 * Runs `fvi` to re-encode a text, returning the canonical text it writes.
 *
 * @param {string} fvi Path to `fvi`.
 * @param {string} text The FVJ1 text.
 * @returns {string} The re-encoded text.
 */
function reencodeOf(fvi, text) {
  const result = runFvi(fvi,
    ['--read-format=fvj1:whole-file', '--write-format=fvj1'], text);

  if (result.status !== 0) {
    throw new Error(`fvi reported an error for a probed text:\n${result.stderr}`);
  }

  return result.stdout.trimEnd();
}

/**
 * Canonicalizes a value-syntax text to its compact form.
 *
 * @param {string} fvi Path to `fvi`.
 * @param {string} text The value text.
 * @returns {string} The compact text, with its newline.
 */
function compactOf(fvi, text) {
  const result = runFvi(fvi, ['--read-format=fval1:whole-file', '--write-format=compact'], text);

  if (result.status !== 0) {
    throw new Error(`fvi reported an error for an expected value:\n${result.stderr}`);
  }

  return result.stdout;
}

/**
 * Writes the case file for one probed entry.
 *
 * @param {string} fvi Path to `fvi`.
 * @param {object} entry The fixture entry.
 * @param {Array<object>} checks The probe checks.
 * @param {?string} reencoded The expected re-encoding, or `null` to skip it.
 * @returns {string} The case file text.
 */
/**
 * Gets the maximal run of checks starting at an index which all satisfy a
 * predicate.
 *
 * @param {Array<object>} checks The checks.
 * @param {number} start The starting index.
 * @param {(check: object) => boolean} isKind The predicate.
 * @returns {Array<object>} The run.
 */
function runOf(checks, start, isKind) {
  let end = start;

  while ((end < checks.length) && isKind(checks[end])) {
    end++;
  }

  return checks.slice(start, end);
}

/**
 * Joins the expressions of a run of checks into a top-level program.
 *
 * @param {Array<object>} run The checks.
 * @returns {string} The program's text.
 */
function exprListOf(run) {
  return run.map((c) => c.expr).join('; ');
}

function probedCaseOf(fvi, entry, checks, reencoded) {
  const writer = new CaseWriter();
  const read   = ['--read-format=fvj1'];
  const value  = `${entry.text}\n`;

  writer.comment(`Generated from the labs FVJ1 conformance fixture, entry "${entry.name}" (${entry.section}). Regenerate with scripts/dev-sync-labs-fixtures.`);
  writer.file('value.fvj1', value);

  // Consecutive checks written in the same format become one command with
  // a top-level program; a failing check is a command of its own.
  for (let i = 0; i < checks.length; i++) {
    const check = checks[i];

    if (check.fvj1 !== undefined) {
      const run = runOf(checks, i, (c) => c.fvj1 !== undefined);
      writer.command(
        CaseWriter.fviCommand(
          [...read, '--write-format=fvj1', exprListOf(run)], 'value.fvj1'),
        { stdout: run.map((c) => `${c.fvj1}\n`).join('') });
      i += run.length - 1;
    } else if (check.value !== undefined) {
      const run = runOf(checks, i, (c) => c.value !== undefined);
      writer.command(
        CaseWriter.fviCommand(
          [...read, '--write-format=compact', exprListOf(run)], 'value.fvj1'),
        { stdout: run.map((c) => compactOf(fvi, c.value)).join('') });
      i += run.length - 1;
    } else {
      const result = runFvi(fvi, [...read, check.expr], value);
      if (result.status !== 1) {
        throw new Error(`${entry.name}: expected \`${check.expr}\` to fail; got status ${result.status}`);
      }
      writer.command(CaseWriter.fviCommand([...read, check.expr], 'value.fvj1'),
        { stdout: '', stderr: result.stderr, status: 1 });
    }
  }

  if (reencoded !== null) {
    writer.command(
      CaseWriter.fviCommand([...read, '--write-format=fvj1'], 'value.fvj1'),
      { stdout: `${reencoded}\n` });
  }

  return writer.text;
}

function main() {
  let fvi = null;
  const rest = [];

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--fvi=')) {
      fvi = arg.slice('--fvi='.length);
    } else {
      rest.push(arg);
    }
  }

  const [fixturePath, outDir] = rest;

  if (!(fvi && fixturePath && outDir)) {
    console.error('Usage: node import-fvj1-fixture.js --fvi=<path> <fixture.json> <out-dir>');
    return 2;
  }

  const guarantees = guaranteesOf(fvi);
  const fixture   = LabsFixtures.parse(
    readFileSync(fixturePath, 'utf-8'), basename(fixturePath));
  const area      = basename(outDir);
  const rejects   = new CaseWriter();
  const skipped   = [];

  rejects.comment('Generated from the labs FVJ1 conformance fixture: the texts it marks `refused`, whose reading is an error. Regenerate with scripts/dev-sync-labs-fixtures.');
  const notes     = [];
  const ahead     = [];
  const findings  = [];
  const unseen    = new Set(AHEAD_OF_SPEC.keys());
  const caseFiles = [];
  let   rejected  = 0;

  for (const c of fixture.cases) {
    try {
      checkRequires(c, guarantees);

      if (BEHIND_SPEC.has(c.name)) {
        throw new Skip(`behind the specification: ${BEHIND_SPEC.get(c.name)}`);
      }

      if ('patches' in c) {
        throw new Skip('a patched value, which this language does not have');
      } else if ('reencode' in c) {
        throw new Skip('a value with no text');
      }

      if ('probes' in c) {
        const checks   = probeChecksOf(c, notes);
        const expected = c.canonical ?? c.text;
        const actual   = reencodeOf(fvi, c.text);
        let   reencoded = expected;

        if (actual !== expected) {
          const tag = topLevelTag(c.text);
          if (tag && LABS_PICKLE_TAGS.has(tag)) {
            notes.push(`${c.name}: skipped the re-encode (the format normalizes \`${tag}\` state, an unknown tag here).`);
            reencoded = null;
          } else {
            findings.push(`${c.name}: the fixture re-encodes to ${expected} but fvi writes ${actual}`);
            reencoded = null;
          }
        }

        caseFiles.push(probedCaseOf(fvi, c, checks, reencoded));
      } else if ('refused' in c) {
        const stderr = errorOutputOf(fvi, c.text);
        const reason = AHEAD_OF_SPEC.get(c.name);

        unseen.delete(c.name);

        if (reason !== undefined) {
          if (stderr === null) {
            ahead.push(`${c.name}: ${reason}`);
          } else {
            findings.push(
              `allowance no longer needed: ${c.name} (fvi reports an error for it)`);
          }
          continue;
        } else if (stderr === null) {
          const tag = topLevelTag(c.text);
          if (tag && LABS_PICKLE_TAGS.has(tag)) {
            throw new Skip(`an error in labs for \`${tag}\`, an unknown tag here`);
          }
          findings.push(`${c.name}: the fixture marks this text \`refused\` but fvi reads it without an error: ${c.text}`);
          continue;
        }

        rejected++;
        const name = `reject-${rejected}.fvj1`;
        rejects.comment(`Entry "${c.name}" (${c.section}).`);
        rejects.file(name, c.text);
        rejects.command(
          CaseWriter.fviCommand(['--read-format=fvj1:whole-file'], name),
          { stdout: '', stderr, status: 1 });
      } else {
        throw new Error(`Entry with neither \`probes\` nor \`refused\`: ${c.name}`);
      }
    } catch (e) {
      if (e instanceof Skip) {
        skipped.push(`${c.name}: ${e.message}`);
      } else {
        throw e;
      }
    }
  }

  for (const name of unseen) {
    findings.push(
      `allowance no longer needed: ${name} (no such \`refused\` entry)`);
  }

  mkdirSync(outDir, { recursive: true });
  caseFiles.forEach((text, i) => {
    writeFileSync(join(outDir, `${area}-${i + 1}.txt`), text);
  });
  writeFileSync(join(outDir, `${area}-rejects.txt`), rejects.text);

  console.log(`Wrote ${caseFiles.length} case files and ${rejected} rejects.`);
  for (const s of skipped) {
    console.error(`skipped: ${s}`);
  }
  for (const a of ahead) {
    console.error(`AHEAD-OF-SPEC: ${a}`);
  }
  for (const n of notes) {
    console.error(`note: ${n}`);
  }
  for (const f of findings) {
    console.error(`FINDING: ${f}`);
  }

  return (findings.length === 0) ? 0 : 1;
}

exit(main());
