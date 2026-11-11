/**
 * Checks that an `npm` tree's lockfile was made from its manifest: that the
 * lockfile's root package (`packages[""]`) declares exactly the
 * dependencies, with exactly the ranges, that the manifest declares. `npm ci`
 * itself accepts a lockfile whose versions merely satisfy the manifest's
 * ranges, so a range changed without updating the lockfile would install the
 * old versions without complaint; this check is what catches that.
 * `scripts/dev-install-deps` runs it before each install. Usage:
 * `node check-lockfile.js <package.json> <package-lock.json>`. Exits 0 if
 * they agree; otherwise prints each disagreement and exits 1.
 */

import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

const [manifestPath, lockPath] = argv.slice(2);

if (!(manifestPath && lockPath)) {
  console.error('Usage: node check-lockfile.js <package.json> <package-lock.json>');
  exit(2);
}

/** The manifest fields that determine what gets installed. */
const FIELDS = [
  'dependencies', 'devDependencies', 'optionalDependencies',
  'peerDependencies'
];

const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
const lockRoot = JSON.parse(readFileSync(lockPath, 'utf-8')).packages?.[''];

if (!lockRoot) {
  console.log(`${lockPath}: no root package entry (\`packages[""]\`).`);
  exit(1);
}

const problems = [];

for (const field of FIELDS) {
  const declared = manifest[field] ?? {};
  const locked   = lockRoot[field] ?? {};
  const deps     = new Set([...Object.keys(declared), ...Object.keys(locked)]);

  for (const dep of [...deps].sort()) {
    const want = declared[dep];
    const have = locked[dep];

    if (have === undefined) {
      problems.push(`\`${dep}\` \`${want}\` is not in the lockfile.`);
    } else if (want === undefined) {
      problems.push(`\`${dep}\` is in the lockfile but not declared.`);
    } else if (want !== have) {
      problems.push(`\`${dep}\` is declared \`${want}\` but locked as \`${have}\`.`);
    }
  }
}

if (problems.length > 0) {
  for (const p of problems) {
    console.log(p);
  }

  exit(1);
}
