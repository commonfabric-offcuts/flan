/**
 * Writes, to stdout, the top-level `package.json` for a built `npm` tree: a
 * private manifest named as given, whose `dependencies` are collected from
 * the given sources. Usage: `node make-tree-manifest.js <name> <source> ...`,
 * where each `<source>` is either a directory of packages (such as
 * `src/fabrival-js`), contributing every dependency of its packages that is
 * not itself one of those packages (that is, the external ones), or a
 * `package.json` file, contributing all of its `dependencies`, as
 * `scripts/lib/dev-common.sh` does for the typechecker's tree.
 *
 * A dependency that more than one source declares must be declared with the
 * same range by each, so that every range has one meaning; a conflict is an
 * error. The dependencies are written in name order.
 *
 * A packages directory's packages are copied into the built tree's
 * `node_modules` after the install has run against this manifest; see
 * `scripts/lib/dev-common.sh`.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

const [name, ...sources] = argv.slice(2);

if (!(name && (sources.length > 0))) {
  console.error('Usage: node make-tree-manifest.js <name> <source> ...');
  exit(2);
}

/**
 * Reads a JSON file.
 *
 * @param {string} path The path.
 * @returns {any} The parsed contents.
 */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

/**
 * The external dependencies of a source, as `[dep, range, declaredBy]`
 * triples.
 *
 * @param {string} source A packages directory or a `package.json` file.
 * @returns {Array<[string, string, string]>} The dependencies.
 */
function dependenciesOf(source) {
  if (!statSync(source).isDirectory()) {
    return Object.entries(readJson(source).dependencies ?? {})
      .map(([dep, range]) => [dep, range, source]);
  }

  const manifests = [];

  for (const entry of readdirSync(source).sort()) {
    const manifestPath = join(source, entry, 'package.json');
    try {
      if (statSync(manifestPath).isFile()) {
        manifests.push([manifestPath, readJson(manifestPath)]);
      }
    } catch {
      // Not a package directory.
    }
  }

  const localNames = new Set(manifests.map(([, m]) => m.name));

  /** @type {Array<[string, string, string]>} */
  const result = [];

  for (const [path, m] of manifests) {
    for (const [dep, range] of Object.entries(m.dependencies ?? {})) {
      if (!localNames.has(dep)) {
        result.push([dep, range, path]);
      }
    }
  }

  return result;
}

const ranges    = new Map();
const declarers = new Map();
let   conflicts = 0;

for (const source of sources) {
  for (const [dep, range, declaredBy] of dependenciesOf(source)) {
    const already = ranges.get(dep);

    if (already === undefined) {
      ranges.set(dep, range);
      declarers.set(dep, declaredBy);
    } else if (already !== range) {
      console.error(`Conflicting ranges for \`${dep}\`: \`${already}\` in ${declarers.get(dep)}, \`${range}\` in ${declaredBy}.`);
      conflicts++;
    }
  }
}

if (conflicts > 0) {
  exit(1);
}

const dependencies = {};

for (const dep of [...ranges.keys()].sort()) {
  dependencies[dep] = ranges.get(dep);
}

const result = {
  name,
  version: '0.0.1',
  type:    'module',
  private: true,
  dependencies
};

stdout.write(`${JSON.stringify(result, null, 2)}\n`);
