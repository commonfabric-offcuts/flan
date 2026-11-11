/**
 * Converts the `labs` project's hash conformance fixture into conformance
 * case files for this project. Usage:
 *
 *     node import-hash-fixture.js --fvi=<path> <fixture.json> <out-dir>
 *
 * The fixture (`hash-conformance.json` in `labs`, a copy of which is kept at
 * `conformance/labs/hash-fixture.json`) records, per case, a `text` (FVJ1)
 * and its `hash` under `fid1` (the byte `stream` fed to SHA-256, the
 * `digest`, and the `string` form `fid1:<base64url>`); see
 * `hash-conformance.md` beside the fixture in `labs`. This tool writes, into
 * `<out-dir>` (whose name is the area), one case file per entry,
 * `<area>-<N>.txt`, numbered in fixture order among the entries written: the
 * entry's `text` as a `value.fvj1` section, and one command which reads it
 * as FVJ1 and evaluates `value.hashUsing(@fid1); value.hash` (`fid1` being
 * Flan's default algorithm), expecting the entry's hash in compact
 * form, `[:fid1:<base64url>:]`, twice. The unit test
 * `fabrival/test/hashFixture.test.js` checks the `stream` and `digest` of
 * every entry in-process; these cases check the same hashes through the
 * CLI.
 *
 * Where the fixture notes a divergence of the `labs` implementation from the
 * format, the entry's own `hash` is the format's outcome and is what gets
 * written. An `equals` note (two entries hash alike) needs nothing: the two
 * entries carry the same hash. An `unclaimed` note (the fixture decoded the
 * text with the named tags unregistered) needs nothing for a `labs` instance
 * tag, which is an unknown tag here anyway, but an entry that relies on a
 * standard tag (`Bytes@1` and the like) being unclaimed describes a value
 * this project's FVJ1 reader cannot produce and is skipped. An entry with
 * `patches` describes a value this language does not have (a symbol with no
 * registry key) and is skipped. An entry whose text the given `fvi` refuses
 * is skipped if the refusal is one this project makes by design (a `hash`
 * whose payload is empty, or a value nested past this project's stated
 * guarantee for depth); any other refusal is reported as a finding and fails
 * the run. Every skip is listed on stderr.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { argv, exit } from 'node:process';

import { CaseWriter } from './CaseWriter.js';
import { LabsFixtures } from './LabsFixtures.js';

/** @type {Set<string>} Tags of `labs` instance types; unknown tags here. */
const LABS_INSTANCE_TAGS = new Set(
  ['Link@1', 'Map@1', 'Set@1', 'Error@1', 'Problematic@1']);

/**
 * @type {RegExp} Matcher for the refusals this project makes by design among
 * the fixture's texts: a `hash` whose payload is empty, and a value nested
 * past this project's stated guarantee for depth.
 */
const KNOWN_REFUSAL_REGEX =
  /(`hash` must be non-empty|Nesting too deep: more than \d+ levels)\.$/;

/** Thrown to skip a case. */
class Skip extends Error {}

/**
 * Runs the given `fvi` on a text, read as FVJ1, and returns the error line
 * if it was refused, or `null` if it parsed.
 *
 * @param {string} fvi Path to the `fvi` to run.
 * @param {string} text The text.
 * @returns {?string} The error line, or `null`.
 */
function refusalOf(fvi, text) {
  const result = spawnSync(
    'node', [fvi, '--read-format=fvj1:whole-file', '--write-format=compact'],
    { input: `${text}\n`, encoding: 'utf-8' });

  if (result.status === 0) {
    return null;
  }

  return result.stderr.trim().split('\n').pop() ?? '(no output)';
}

/**
 * Makes the case text for one entry, or throws `Skip`.
 *
 * @param {string} fvi Path to the `fvi` to run.
 * @param {object} entry The fixture entry.
 * @returns {string} The case file text.
 */
function caseTextOf(fvi, entry) {
  if (entry.patches) {
    throw new Skip('has `patches` (a value this language does not have)');
  }

  for (const tag of entry.unclaimed ?? []) {
    if (!LABS_INSTANCE_TAGS.has(tag)) {
      throw new Skip(`relies on standard tag \`${tag}\` being unclaimed`);
    }
  }

  const refusal = refusalOf(fvi, entry.text);

  if (refusal !== null) {
    if (KNOWN_REFUSAL_REGEX.test(refusal)) {
      throw new Skip(`refused by design: ${refusal}`);
    }
    throw new Error(`Finding: refused, but not by design: ${entry.name}\n  ${refusal}`);
  }

  const match = /^fid1:([A-Za-z0-9_-]+)$/.exec(entry.hash.string);

  if (!match) {
    throw new Error(`Unexpected hash string: ${entry.hash.string}`);
  }

  const expected = `[:fid1:${match[1]}:]\n`;
  const writer   = new CaseWriter();
  const args     = ['--read-format=fvj1', '--write-format=compact'];

  writer.comment(`Generated from the labs hash conformance fixture, entry "${entry.name}" (${entry.section}). Regenerate with scripts/dev-sync-labs-fixtures.`);
  writer.file('value.fvj1', `${entry.text}\n`);
  writer.command(
    CaseWriter.fviCommand(
      [...args, 'value.hashUsing(@fid1); value.hash'], 'value.fvj1'),
    { stdout: `${expected}${expected}` });

  return writer.text;
}

/**
 * Main entry point.
 *
 * @returns {number} Exit status.
 */
function main() {
  const args = argv.slice(2);
  const fvi  = args.find((a) => a.startsWith('--fvi='))?.slice('--fvi='.length);
  const rest = args.filter((a) => !a.startsWith('--'));

  if (!(fvi && (rest.length === 2))) {
    console.error('Usage: node import-hash-fixture.js --fvi=<path> <fixture.json> <out-dir>');
    return 2;
  }

  const [fixturePath, outDir] = rest;
  const area    = basename(outDir);
  const fixture = LabsFixtures.parse(
    readFileSync(fixturePath, 'utf-8'), basename(fixturePath));
  let   written = 0;
  let   skipped = 0;

  mkdirSync(outDir, { recursive: true });

  for (const entry of fixture.cases) {
    let text;

    try {
      text = caseTextOf(fvi, entry);
    } catch (e) {
      if (e instanceof Skip) {
        console.error(`Skipped: ${entry.name}: ${e.message}`);
        skipped++;
        continue;
      }
      throw e;
    }

    written++;
    writeFileSync(join(outDir, `${area}-${written}.txt`), text);
  }

  console.log(`Wrote ${written} case file(s) into ${outDir}; skipped ${skipped}.`);
  return 0;
}

exit(main());
