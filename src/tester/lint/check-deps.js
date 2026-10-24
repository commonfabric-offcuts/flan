// Checks the intra-package dependency structure of a JS tree's `lib/`, which is
// organized as submodules (one subdirectory each, with an `index.js` entry
// point). Usage: `node check-deps.js <tree-dir>`.
//
// What is checked:
//
// * No circular dependencies, at the file level (and so also at the submodule
//   level). `#x/<module>` resolves to `lib/<module>/index.js`, and
//   `#x/<module>/<Name>` to `lib/<module>/<Name>.js`.
// * A file imports a sibling in its own submodule as `#x/<module>/<Name>`, and
//   anything in another submodule only through that submodule's entry point,
//   `#x/<module>`. (The entry point itself imports its own files directly.)
// * Every `#x/...` import resolves to a file that exists.
//
// Exits 0 if all is well, 1 with a report if not, 2 on usage problems.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { argv, exit } from 'node:process';

/**
 * Finds all `.js` files under a directory, recursively.
 *
 * @param {string} dir The directory.
 * @returns {Array<string>} The file paths.
 */
function findJsFiles(dir) {
  const result = [];

  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      result.push(...findJsFiles(path));
    } else if (name.endsWith('.js')) {
      result.push(path);
    }
  }

  return result;
}

/**
 * Extracts the `#x/...` import and re-export sources from a file.
 *
 * @param {string} path The file path.
 * @returns {Array<string>} The sources, e.g. `#x/util` or `#x/util/Base64Url`.
 */
function importsOf(path) {
  const text   = readFileSync(path, 'utf-8');
  const result = [];

  for (const match of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+'(#x\/[^']+)';/gms)) {
    result.push(match[1]);
  }

  return result;
}

/**
 * Main entry point.
 *
 * @returns {number} The exit code.
 */
function main() {
  const [treeDir] = argv.slice(2);

  if (!treeDir) {
    console.error('Usage: node check-deps.js <tree-dir>');
    return 2;
  }

  const libDir   = join(treeDir, 'lib');
  const files    = findJsFiles(libDir).sort();
  const problems = [];
  const graph    = new Map(); // relative path -> array of relative paths

  const relOf = (path) => relative(libDir, path).split(sep).join('/');

  for (const file of files) {
    const rel     = relOf(file);
    const module  = rel.split('/')[0];
    const isIndex = (rel === `${module}/index.js`);
    const targets = [];

    for (const source of importsOf(file)) {
      const parts = source.slice('#x/'.length).split('/');
      let   target;

      if (parts.length === 1) {
        target = `${parts[0]}/index.js`;
        if (parts[0] === module) {
          problems.push(`${rel}: imports its own submodule's entry point (\`${source}\`); import the sibling directly.`);
        }
      } else if (parts.length === 2) {
        target = `${parts[0]}/${parts[1]}.js`;
        if (parts[0] !== module) {
          problems.push(`${rel}: reaches into submodule \`${parts[0]}\` (\`${source}\`); import \`#x/${parts[0]}\` instead.`);
        }
      } else {
        problems.push(`${rel}: unexpected import form \`${source}\`.`);
        continue;
      }

      if (!files.some((f) => relOf(f) === target)) {
        problems.push(`${rel}: \`${source}\` does not resolve to a file.`);
        continue;
      }

      targets.push(target);
    }

    if (isIndex && targets.some((t) => !t.startsWith(`${module}/`))) {
      problems.push(`${rel}: a submodule entry point may only re-export its own files.`);
    }

    graph.set(rel, targets);
  }

  // Cycle detection: DFS with colors.
  const state = new Map(); // 0/undefined = unvisited, 1 = in progress, 2 = done
  const stack = [];

  const visit = (node) => {
    if (state.get(node) === 2) {
      return;
    } else if (state.get(node) === 1) {
      const cycle = [...stack.slice(stack.indexOf(node)), node];
      problems.push(`Circular dependency: ${cycle.join(' -> ')}`);
      return;
    }

    state.set(node, 1);
    stack.push(node);
    for (const target of graph.get(node) ?? []) {
      visit(target);
    }
    stack.pop();
    state.set(node, 2);
  };

  for (const node of graph.keys()) {
    visit(node);
  }

  if (problems.length !== 0) {
    console.error(`Dependency problems in ${treeDir}/lib:`);
    for (const p of [...new Set(problems)]) {
      console.error(`  ${p}`);
    }
    return 1;
  }

  console.log(`Dependency structure OK: ${files.length} file(s) in ${treeDir}/lib.`);
  return 0;
}

exit(main());
