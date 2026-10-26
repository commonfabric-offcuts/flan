// Checks the dependency structure of a JS tree of `@this/*` packages. Usage:
// `node check-deps.js <tree-dir>`, where `<tree-dir>` holds one directory per
// package, each with a `package.json`, an `index.js` entry point (CLI packages
// may have none), `export/`, optionally `private/`, optionally `bin/`, and
// `test/`.
//
// Import specifiers and what they resolve to:
//
// * `@this/<pkg>` is `<pkg>/index.js`: a package's entry point.
// * `#x/<Name>` is `<pkg>/export/<Name>.js` and `#p/<Name>` is
//   `<pkg>/private/<Name>.js`, in the importing file's own package.
//
// What is checked:
//
// * Every such import resolves to a file that exists.
// * No circular dependencies, at the file level (and so also at the package
//   level).
// * A file imports another package only as `@this/<pkg>`, never a deeper
//   path. (`@this/<pkg>/...` is also rejected.)
// * A file imports its own package's entry point only from `test/`; code
//   imports its siblings as `#x/` or `#p/`.
// * A package's `index.js` re-exports only its own `export/` files, or (for
//   an umbrella package such as `@this/fabrival`) other packages' entry points.
// * `private/` files are imported only from within their package (which the
//   `#p/` form already guarantees; a file in another package cannot reach
//   them).
// * A package's `package.json` `dependencies` lists exactly the `@this/*`
//   packages that its runtime files (`index.js`, `export/`, `private/`,
//   `bin/`) import. Test-only imports need no entry, since the built tree
//   makes every package available to every test.
//
// Specifiers outside the `@this/` and `#` namespaces (`node:*`, external
// packages, the test tooling's `fabrival-tester/`) are not this tool's
// business and are ignored.
//
// Exits 0 if all is well, 1 with a report if not, 2 on usage problems.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
      if (name !== 'node_modules') {
        result.push(...findJsFiles(path));
      }
    } else if (name.endsWith('.js')) {
      result.push(path);
    }
  }

  return result;
}

/**
 * Extracts the `@this/...`, `#x/...`, and `#p/...` import and re-export
 * sources from a file.
 *
 * @param {string} path The file path.
 * @returns {Array<string>} The sources.
 */
function importsOf(path) {
  const text   = readFileSync(path, 'utf-8');
  const result = [];

  for (const match of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+'((?:@this\/|#x\/|#p\/)[^']+)';/gms)) {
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

  const packages = readdirSync(treeDir)
    .filter((name) => existsSync(join(treeDir, name, 'package.json')))
    .sort();
  const files    = packages
    .flatMap((pkg) => findJsFiles(join(treeDir, pkg)))
    .sort();
  const fileSet  = new Set(files.map((f) => relative(treeDir, f).split(sep).join('/')));
  const problems = [];
  const graph    = new Map(); // relative path -> array of relative paths
  // Package -> Set of packages its runtime files import.
  const runtimeDeps = new Map();

  const relOf = (path) => relative(treeDir, path).split(sep).join('/');

  for (const pkg of packages) {
    runtimeDeps.set(pkg, new Set());
  }

  for (const file of files) {
    const rel     = relOf(file);
    const [pkg, where] = rel.split('/');
    const isIndex = (rel === `${pkg}/index.js`);
    const isTest  = (where === 'test');
    const targets = [];

    for (const source of importsOf(file)) {
      let target;

      if (source.startsWith('@this/')) {
        const parts = source.slice('@this/'.length).split('/');
        if (parts.length !== 1) {
          problems.push(`${rel}: reaches into package \`${parts[0]}\` (\`${source}\`); import \`@this/${parts[0]}\` instead.`);
          continue;
        }
        const [other] = parts;
        if (!packages.includes(other)) {
          problems.push(`${rel}: \`${source}\` is not a package of this tree.`);
          continue;
        }
        if ((other === pkg) && !isTest) {
          problems.push(`${rel}: imports its own package's entry point (\`${source}\`); import the sibling as \`#x/\` or \`#p/\`.`);
          continue;
        }
        if ((other !== pkg) && !isTest) {
          runtimeDeps.get(pkg).add(other);
        }
        target = `${other}/index.js`;
      } else {
        const [prefix, name] = [source.slice(0, 3), source.slice(3)];
        const dir = (prefix === '#x/') ? 'export' : 'private';
        if (name.includes('/')) {
          problems.push(`${rel}: unexpected import form \`${source}\`.`);
          continue;
        }
        target = `${pkg}/${dir}/${name}.js`;
      }

      if (!fileSet.has(target)) {
        problems.push(`${rel}: \`${source}\` does not resolve to a file.`);
        continue;
      }

      targets.push(target);
    }

    if (isIndex && targets.some((t) => !(t.startsWith(`${pkg}/export/`) || t.endsWith('/index.js')))) {
      problems.push(`${rel}: a package entry point may only re-export its own \`export/\` files or other packages' entry points.`);
    }

    graph.set(rel, targets);
  }

  // Declared dependencies must match the runtime imports exactly.
  for (const pkg of packages) {
    const manifest = JSON.parse(readFileSync(join(treeDir, pkg, 'package.json'), 'utf-8'));
    const declared = new Set(Object.keys(manifest.dependencies ?? {})
      .filter((d) => d.startsWith('@this/'))
      .map((d) => d.slice('@this/'.length)));
    const actual   = runtimeDeps.get(pkg);

    for (const dep of actual) {
      if (!declared.has(dep)) {
        problems.push(`${pkg}/package.json: missing dependency \`@this/${dep}\`, which the package imports.`);
      }
    }
    for (const dep of declared) {
      if (!actual.has(dep)) {
        problems.push(`${pkg}/package.json: declares dependency \`@this/${dep}\`, which the package does not import.`);
      }
    }
    if (manifest.name !== `@this/${pkg}`) {
      problems.push(`${pkg}/package.json: name is \`${manifest.name}\`; expected \`@this/${pkg}\`.`);
    }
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
    console.error(`Dependency problems in ${treeDir}:`);
    for (const p of [...new Set(problems)]) {
      console.error(`  ${p}`);
    }
    return 1;
  }

  console.log(`Dependency structure OK: ${packages.length} package(s), ${files.length} file(s) in ${treeDir}.`);
  return 0;
}

exit(main());
