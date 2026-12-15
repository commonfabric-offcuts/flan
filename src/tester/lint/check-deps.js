/**
 * Checks the dependency structure of a JS tree of `@this/*` packages, and
 * the sectioning of `import` statements in every JS file. Usage:
 *
 *     node check-deps.js <tree-dir>
 *     node check-deps.js --sections <path> ...
 *
 * In the first form `<tree-dir>` holds one directory per package, each with a
 * `package.json`, an `index.js` entry point (CLI packages may have none),
 * `export/`, optionally `private/`, optionally `bin/`, `test/`, and
 * optionally `bench/` (benchmark cases, treated as `test/` is); every
 * check below runs. In the second form only the import-section check runs,
 * over the given files and directories (recursively, `.js` and `.mjs`), for
 * trees that are not package trees such as the test tooling.
 *
 * Import specifiers and what they resolve to:
 *
 * * `@this/<pkg>` is `<pkg>/index.js`: a package's entry point.
 * * `#x/<Name>` is `<pkg>/export/<Name>.js` and `#p/<Name>` is
 *   `<pkg>/private/<Name>.js`, in the importing file's own package.
 * * `#generated/<Name>` is `<pkg>/generated/<Name>.js`, a file which the build
 *   writes into the built package and which is never in the source tree
 *   (`@this/flan-system`'s embedded system Flan modules), so it takes no part
 *   in the checks below.
 *
 * What is checked:
 *
 * * Every such import resolves to a file that exists.
 * * No circular dependencies between files, an `@this/<pkg>` import being a
 *   dependency on `<pkg>/index.js`.
 * * No circular dependencies between packages, a package depending on each
 *   package its runtime files (as listed below) import.
 * * A file imports another package only as `@this/<pkg>`, never a deeper path.
 *   (`@this/<pkg>/...` is also reported as a problem.)
 * * A file imports its own package's entry point only from `test/` or
 *   `bench/`; code imports its siblings as `#x/` or `#p/`.
 * * A package's `index.js` re-exports only its own `export/` files, or (for
 *   an umbrella package such as `@this/flan`) other packages' entry points,
 *   and names what it re-exports: never `export *`.
 * * A file of another package imports from an umbrella package only what the
 *   umbrella's own `export/` files define (`Flan`, of `@this/flan`): a class
 *   of another package is imported from that package.
 * * `private/` files are imported only from within their package (which the
 *   `#p/` form already guarantees; a file in another package cannot reach
 *   them).
 * * A package's `package.json` `dependencies` lists exactly the `@this/*`
 *   packages that its runtime files (`index.js`, `export/`, `private/`,
 *   `bin/`) import. Test-only and benchmark-only imports need no entry,
 *   since the built tree makes every package available to every test and
 *   benchmark.
 *
 * Specifiers outside the `@this/` and `#` namespaces (`node:*`, external
 * packages, the test tooling's `flan-tester/`) take no part in the
 * dependency checks.
 *
 * Import sections, checked in every file: the `import` statements come before
 * any other code (only comments and blank lines may precede them), and fall
 * into sections in this order, each separated from the next by exactly one
 * blank line, with no blank line inside a section:
 *
 * 1. Node builtins (`node:...`).
 * 2. External packages.
 * 3. Other packages of this project (`@this/...`, and in tests the test
 *    tooling's `flan-tester/...`).
 * 4. Intra-package (`#x/...`, `#p/...`).
 *
 * Exactly one blank line follows the last import. (Re-exports, `export ...
 * from`, are not imports and are not sectioned.)
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { argv, exit } from 'node:process';

/**
 * Finds all `.js` (and optionally `.mjs`) files under a directory,
 * recursively.
 *
 * @param {string} dir The directory.
 * @param {boolean} [withMjs] Whether to include `.mjs` files. Default
 *   `false`.
 * @returns {Array<string>} The file paths.
 */
function findJsFiles(dir, withMjs = false) {
  const result = [];

  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'node_modules') {
        result.push(...findJsFiles(path, withMjs));
      }
    } else if (name.endsWith('.js') || (withMjs && name.endsWith('.mjs'))) {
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
 * Finds the cycles in a directed graph, by depth-first search.
 *
 * @param {Map<string, Iterable<string>>} graph The graph, as a map from each
 *   node to the nodes it has edges to.
 * @param {string} label The label for each problem reported.
 * @returns {Array<string>} The problems found, one per cycle found, each as
 *   `<label>: <node> -> ... -> <node>`.
 */
function cycleProblemsOf(graph, label) {
  const problems = [];
  // Per node: 0/undefined = unvisited, 1 = in progress, 2 = done.
  const state    = new Map();
  const stack    = [];

  const visit = (node) => {
    if (state.get(node) === 2) {
      return;
    } else if (state.get(node) === 1) {
      const cycle = [...stack.slice(stack.indexOf(node)), node];
      problems.push(`${label}: ${cycle.join(' -> ')}`);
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

  return problems;
}

/**
 * Gets the section number of an import specifier: `0` for a Node builtin, `1`
 * for an external package, `2` for another package of this project, `3` for
 * an intra-package import.
 *
 * @param {string} specifier The specifier.
 * @returns {number} The section.
 */
function sectionOf(specifier) {
  if (specifier.startsWith('node:')) {
    return 0;
  } else if (specifier.startsWith('@this/') || specifier.startsWith('flan-tester/')) {
    return 2;
  } else if (specifier.startsWith('#')) {
    return 3;
  }

  return 1;
}

/**
 * Checks the sectioning of a file's `import` statements, per the header
 * comment.
 *
 * @param {string} path The file path, for messages.
 * @param {string} text The file's text.
 * @returns {Array<string>} The problems found, each as `<path>:<line>: ...`.
 */
function sectionProblemsOf(path, text) {
  const lines    = text.split('\n');
  const problems = [];
  const report   = (line, what) => problems.push(`${path}:${line + 1}: ${what}`);

  // Skip the preamble: a shebang, comments (line or block), and blank lines.
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('#!') || line.startsWith('//') || (line.trim() === '')) {
      i++;
    } else if (line.startsWith('/*')) {
      while ((i < lines.length) && !lines[i].includes('*/')) {
        i++;
      }
      i++;
    } else {
      break;
    }
  }

  // Collect the import block: `import` statements and blank lines, up to the
  // first line that is neither.
  const imports = []; // `{ start, end, specifier }`, line indices inclusive.
  while (i < lines.length) {
    if (lines[i].startsWith('import ')) {
      const start = i;
      let   match = null;
      while ((i < lines.length) && (match === null)) {
        match = /(?:\bfrom\s+|^import\s+)'([^']+)';\s*$/.exec(lines[i]);
        if (match === null) {
          i++;
        }
      }
      if (match === null) {
        report(start, 'unterminated `import` statement.');
        return problems;
      }
      imports.push({ start, end: i, specifier: match[1] });
      i++;
    } else if (lines[i].trim() === '') {
      i++;
    } else {
      break;
    }
  }

  // Any `import` statement after the block is out of place.
  for (let j = i; j < lines.length; j++) {
    if (lines[j].startsWith('import ')) {
      report(j, '`import` after other code; imports come first.');
    }
  }

  if (imports.length === 0) {
    return problems;
  }

  for (let k = 1; k < imports.length; k++) {
    const prev    = imports[k - 1];
    const current = imports[k];
    const gap     = current.start - prev.end - 1;
    const prevSec = sectionOf(prev.specifier);
    const sec     = sectionOf(current.specifier);

    if (sec < prevSec) {
      report(current.start, `\`${current.specifier}\` belongs in an earlier section than \`${prev.specifier}\`.`);
    } else if (sec === prevSec) {
      if (gap !== 0) {
        report(current.start, `blank line within a section, before \`${current.specifier}\`.`);
      } else if (current.specifier < prev.specifier) {
        report(current.start, `\`${current.specifier}\` is out of order after \`${prev.specifier}\`.`);
      }
    } else if (gap !== 1) {
      report(current.start, `expected one blank line between sections, before \`${current.specifier}\`; found ${gap}.`);
    }
  }

  const last  = imports[imports.length - 1].end;
  let   blank = 0;
  while ((last + 1 + blank < lines.length) && (lines[last + 1 + blank].trim() === '')) {
    blank++;
  }
  if ((last + 1 + blank < lines.length) && (blank !== 1)) {
    report(last + 1, `expected one blank line after the last import; found ${blank}.`);
  }

  return problems;
}

/**
 * Finds the imports from an umbrella package (one whose entry point
 * re-exports other packages' entry points) of a name it does not define
 * itself, in the files of other packages: those import a class from the
 * package which defines it, not through the umbrella.
 *
 * @param {string} treeDir The tree.
 * @param {Array<string>} packages The tree's packages.
 * @param {Array<string>} files The tree's files.
 * @returns {Array<string>} The problems found.
 */
function umbrellaProblemsOf(treeDir, packages, files) {
  const problems = [];
  // Umbrella package -> the names its own `export/` files define.
  const umbrellas = new Map();

  for (const pkg of packages) {
    const index = join(treeDir, pkg, 'index.js');
    const text  = existsSync(index) ? readFileSync(index, 'utf-8') : '';

    if (/\bfrom\s+'@this\//.test(text)) {
      umbrellas.set(pkg, new Set([...text.matchAll(
        /^export\s*\{\s*(\w+)\s*\}\s*from\s+'#x\//gm)].map((m) => m[1])));
    }
  }

  for (const file of files) {
    const rel   = relative(treeDir, file).split(sep).join('/');
    const [pkg] = rel.split('/');
    const text  = readFileSync(file, 'utf-8');

    for (const [umbrella, own] of umbrellas) {
      if (pkg === umbrella) {
        continue;
      }

      const spec = `'@this/${umbrella}'`;

      for (const match of text.matchAll(
        new RegExp(`^import\\s*([^;]*?)\\s*from\\s+${spec};`, 'gms'))) {
        const names = match[1].startsWith('{')
          ? match[1].replace(/[{}]/g, '').split(',').map((n) => n.trim())
            .filter((n) => n !== '')
          : [match[1]];
        const other = names.filter((n) => !own.has(n));

        if (other.length !== 0) {
          problems.push(`${rel}: imports \`${other.join('`, `')}\` through the umbrella \`@this/${umbrella}\`; import from the package which defines it.`);
        }
      }
    }
  }

  return problems;
}

/**
 * Runs only the import-section check over the given paths.
 *
 * @param {Array<string>} paths Files and directories.
 * @returns {number} The exit code.
 */
function sectionsMain(paths) {
  const files = paths
    .flatMap((p) => (statSync(p).isDirectory() ? findJsFiles(p, true) : [p]))
    .sort();
  const problems = files
    .flatMap((f) => sectionProblemsOf(f, readFileSync(f, 'utf-8')));

  if (problems.length !== 0) {
    console.error('Import section problems:');
    for (const p of problems) {
      console.error(`  ${p}`);
    }
    return 1;
  }

  console.log(`Import sections OK: ${files.length} file(s).`);
  return 0;
}

/**
 * Main entry point.
 *
 * @returns {number} The exit code.
 */
function main() {
  const args = argv.slice(2);

  if (args[0] === '--sections') {
    if (args.length < 2) {
      console.error('Usage: node check-deps.js --sections <path> ...');
      return 2;
    }
    return sectionsMain(args.slice(1));
  }

  const [treeDir] = args;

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
    // Benchmarks are held to the same rules as tests.
    const isTest  = (where === 'test') || (where === 'bench');
    const targets = [];

    problems.push(...sectionProblemsOf(rel, readFileSync(file, 'utf-8')));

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
      } else if (source.startsWith('#generated/')) {
        // Written by the build; never in the source tree (see the header).
        continue;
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

    if (isIndex && /^export\s*\*/m.test(readFileSync(file, 'utf-8'))) {
      problems.push(`${rel}: a package entry point names what it re-exports, never \`export *\`.`);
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

  problems.push(
    ...umbrellaProblemsOf(treeDir, packages, files),
    ...cycleProblemsOf(graph, 'Circular dependency'),
    ...cycleProblemsOf(runtimeDeps, 'Circular package dependency'));

  if (problems.length !== 0) {
    console.error(`Dependency problems in ${treeDir}:`);
    for (const p of [...new Set(problems)]) {
      console.error(`  ${p}`);
    }
    return 1;
  }

  console.log(`Dependency structure and import sections OK: ${packages.length} package(s), ${files.length} file(s) in ${treeDir}.`);
  return 0;
}

exit(main());
