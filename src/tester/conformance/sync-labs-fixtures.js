/**
 * Imports the `labs` conformance fixtures: copies them from a committed state
 * of the sibling `labs` checkout into `conformance/labs/`, records where they
 * came from, and regenerates the case areas derived from them. Usage:
 *
 *     node sync-labs-fixtures.js --labs=<dir> (--ref=<git-ref> | --recorded) \
 *         --fvi=<path> <conformance-dir>
 *
 * `--recorded` takes the commit that `provenance.json` already records, and
 * records the ref it already names, so that a run with it checks the
 * importers against the fixtures they were last run on, and changes nothing
 * unless the importers' output has changed.
 *
 * We read each fixture with `git show <ref>:<path>` from the `labs` checkout
 * (never from its working tree, so that what we import is a committed state)
 * and write it to its copy, named by `LabsFixtures.js`. Beside the copies,
 * `provenance.json` records the `labs` commit (full hash, the ref it was
 * named by, and its commit date) and, per copy, its path within `labs`, its
 * SHA-256, and its case count. Then we empty the generated areas,
 * `labs/fvj1Fixture/` and `labs/hashFixture/`, of case files and rebuild
 * them with `import-fvj1-fixture.js` and `import-hash-fixture.js` against
 * the given `fvi`, so that renumbering can leave no stale file. A
 * second run at the same ref changes nothing.
 * `scripts/dev-sync-labs-fixtures` wraps this.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import { LabsFixtures } from './LabsFixtures.js';

/** @type {string} The directory this script is in. */
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * @type {ReadonlyArray<{ fixture: { name: string, from: string },
 *   area: string, converter: string }>} The generated areas: which fixture
 * each is derived from, the area's name under `fvj1/`, and the converter
 * that makes it.
 */
const AREAS = Object.freeze([
  {
    fixture:   LabsFixtures.FVJ1,
    area:      'fvj1Fixture',
    converter: 'import-fvj1-fixture.js'
  },
  {
    fixture:   LabsFixtures.HASH,
    area:      'hashFixture',
    converter: 'import-hash-fixture.js'
  }
]);

/**
 * Runs `git` in the `labs` checkout, returning its stdout.
 *
 * @param {string} labsDir The checkout.
 * @param {Array<string>} args The arguments.
 * @returns {string} The output.
 * @throws {Error} Thrown if `git` fails.
 */
function git(labsDir, args) {
  const result = spawnSync('git', ['-C', labsDir, ...args], {
    encoding:  'utf-8',
    maxBuffer: 64 * 1024 * 1024
  });

  if (result.status !== 0) {
    const detail = (result.stderr ?? result.error?.message ?? '').trim();
    throw new Error(`git ${args.join(' ')} failed: ${detail}`);
  }

  return result.stdout;
}

/**
 * Writes a file only if its contents differ, so that an unchanged import
 * leaves the file untouched.
 *
 * @param {string} path The path.
 * @param {string} text The contents.
 * @returns {boolean} Whether the file changed.
 */
function writeIfChanged(path, text) {
  if (existsSync(path) && (readFileSync(path, 'utf-8') === text)) {
    return false;
  }

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/**
 * Removes the case files of a generated area, so that regeneration starts
 * from nothing.
 *
 * @param {string} areaDir The area directory.
 * @returns {number} How many files were removed.
 */
function clearArea(areaDir) {
  if (!existsSync(areaDir)) {
    return 0;
  }

  let count = 0;

  for (const name of readdirSync(areaDir)) {
    if (name.endsWith('.txt')) {
      unlinkSync(join(areaDir, name));
      count++;
    }
  }

  return count;
}

/**
 * Main entry point.
 *
 * @returns {number} Exit status.
 */
function main() {
  let   labsDir  = null;
  let   ref      = null;
  let   recorded = false;
  let   fvi      = null;
  const rest     = [];

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--labs=')) {
      labsDir = arg.slice('--labs='.length);
    } else if (arg.startsWith('--ref=')) {
      ref = arg.slice('--ref='.length);
    } else if (arg === '--recorded') {
      recorded = true;
    } else if (arg.startsWith('--fvi=')) {
      fvi = arg.slice('--fvi='.length);
    } else {
      rest.push(arg);
    }
  }

  const [conformanceDir] = rest;

  if (!(labsDir && ((ref === null) === recorded) && fvi && conformanceDir
        && (rest.length === 1))) {
    console.error('Usage: node sync-labs-fixtures.js --labs=<dir> (--ref=<git-ref> | --recorded) --fvi=<path> <conformance-dir>');
    return 2;
  }

  const provenancePath = join(
    conformanceDir, LabsFixtures.relativePathOf(LabsFixtures.PROVENANCE_NAME));

  // The commit to read: the one named, or the one the last run recorded,
  // with the ref the last run recorded.
  let commitName = ref;

  if (recorded) {
    const { labs } =
      LabsFixtures.parseProvenance(readFileSync(provenancePath, 'utf-8'));

    commitName = labs.commit;
    ref        = labs.ref;
  }

  // The commit, and its date.
  const commit =
    git(labsDir, ['rev-parse', '--verify', `${commitName}^{commit}`]).trim();
  const date   = git(labsDir, ['log', '-1', '--format=%cI', commit]).trim();

  console.log(`labs: ${commit} (${ref}, ${date})`);

  // The copies.
  const files = {};

  for (const fixture of LabsFixtures.ALL) {
    const text    = git(labsDir, ['show', `${commit}:${fixture.from}`]);
    const parsed  = LabsFixtures.parse(text, fixture.name);
    const path    = join(conformanceDir, LabsFixtures.relativePathOf(fixture));
    const changed = writeIfChanged(path, text);
    const sha256  = createHash('sha256').update(text).digest('hex');

    const count = parsed.cases.length;

    files[fixture.name] = { from: fixture.from, sha256, cases: count };
    console.log(
      `${fixture.name}: ${count} case(s), ${changed ? 'updated' : 'unchanged'}`);
  }

  // The provenance.
  const provenance = { labs: { commit, ref, date }, files };
  const provenanceChanged =
    writeIfChanged(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`);

  console.log(`${LabsFixtures.PROVENANCE_NAME}: ${
    provenanceChanged ? 'updated' : 'unchanged'}`);

  // The generated areas.
  for (const { fixture, area, converter } of AREAS) {
    const areaDir     = join(conformanceDir, LabsFixtures.DIR, area);
    const fixturePath =
      join(conformanceDir, LabsFixtures.relativePathOf(fixture));
    const removed     = clearArea(areaDir);

    console.log(`${area}: removed ${removed} generated file(s); regenerating...`);

    const result = spawnSync('node', [
      join(SCRIPT_DIR, converter), `--fvi=${fvi}`, fixturePath, areaDir
    ], { stdio: 'inherit' });

    if (result.status !== 0) {
      console.error(`${converter} failed with status ${result.status}.`);
      return 1;
    }
  }

  return 0;
}

exit(main());
