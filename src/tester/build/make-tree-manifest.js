/**
 * Writes, to stdout, the top-level `package.json` for a built package tree: a
 * private manifest named as given, whose `dependencies` are every dependency of
 * the tree's packages that is not itself one of those packages (that is, the
 * external ones). Usage: `node make-tree-manifest.js <tree-src-dir> <name>
 * [<dep>=<version> ...]`, where each `<dep>=<version>` is an extra dependency
 * to include, as `scripts/dev-typecheck` does for the compiler.
 *
 * The packages themselves are copied into the built tree's `node_modules`
 * after `npm install` has run against this manifest; see `scripts/lib/
 * dev-common.sh`.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

const [treeSrc, name, ...extras] = argv.slice(2);

if (!(treeSrc && name)) {
  console.error('Usage: node make-tree-manifest.js <tree-src-dir> <name> [<dep>=<version> ...]');
  exit(2);
}

const manifests = [];

for (const entry of readdirSync(treeSrc).sort()) {
  const manifestPath = join(treeSrc, entry, 'package.json');
  try {
    if (statSync(manifestPath).isFile()) {
      manifests.push(JSON.parse(readFileSync(manifestPath, 'utf-8')));
    }
  } catch {
    // Not a package directory.
  }
}

const localNames   = new Set(manifests.map((m) => m.name));
const dependencies = {};

for (const m of manifests) {
  for (const [dep, version] of Object.entries(m.dependencies ?? {})) {
    if (!localNames.has(dep)) {
      dependencies[dep] = version;
    }
  }
}

for (const extra of extras) {
  const match = /^([^=]+)=(.+)$/.exec(extra);

  if (!match) {
    console.error(`Bad extra dependency: ${extra}`);
    exit(2);
  }

  dependencies[match[1]] = match[2];
}

const result = {
  name,
  version: '0.0.1',
  type:    'module',
  private: true,
  dependencies
};

stdout.write(`${JSON.stringify(result, null, 2)}\n`);
