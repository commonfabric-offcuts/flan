/**
 * Bundles a JS tree's unit tests, plus the harness in `shim.js`, into a single
 * browser module script (a module, so that the library's top-level `await`
 * bundles; `index.html` loads it as one). Usage: `node build-bundle.js
 * <tree-dir> <output-dir>`, where `<tree-dir>` is a built tree under `out/`
 * (so that its `package.json` `imports` resolve) and `<output-dir>` receives
 * `bundle.js` and `index.html`.
 */

import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import esbuild from 'esbuild';

const thisDir   = dirname(fileURLToPath(import.meta.url));
const testerDir = dirname(thisDir);

async function findTests(dir) {
  const found = [];
  let   entries;

  try {
    entries = await readdir(dir, { withFileTypes: true, recursive: true });
  } catch {
    return found; // No such directory.
  }

  for (const entry of entries) {
    if (entry.isFile() && /\.test\.(js|mjs|cjs)$/.test(entry.name)) {
      found.push(join(entry.parentPath, entry.name));
    }
  }

  return found.sort();
}

/**
 * Finds the packages whose manifests mark them as Node-only
 * (`"flan": { "nodeOnly": true }`), whose code a browser cannot load, and
 * so whose tests the bundle leaves out.
 *
 * @param {string} packagesDir The built tree's `node_modules/@this`.
 * @returns {Promise<Array<string>>} Those packages' directories.
 */
async function findNodeOnly(packagesDir) {
  const found = [];
  let   entries;

  try {
    entries = await readdir(packagesDir, { withFileTypes: true });
  } catch {
    return found; // No such directory.
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const dir      = join(packagesDir, entry.name);
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'));

    if (manifest.flan?.nodeOnly === true) {
      found.push(dir);
    }
  }

  return found;
}

async function main() {
  const [treeDir, outDir] = argv.slice(2).map((p) => resolve(p));

  if (!(treeDir && outDir)) {
    console.error('Usage: build-bundle.js <tree-dir> <output-dir>');
    return 2;
  }

  // A product tree's tests live inside its assembled packages; this tooling's
  // own live directly in `test/`. Same two places as `jest.config.mjs`.
  // Node-only packages' tests are left out (see `findNodeOnly()`), and so are
  // the tests of this tooling's Node-only parts, in `test/node/`.
  const packagesDir = join(treeDir, 'node_modules', '@this');
  const nodeOnly    = await findNodeOnly(packagesDir);
  const tests       = (await findTests(join(treeDir, 'test')))
    .concat(await findTests(packagesDir))
    .filter((t) => /[/\\]test[/\\]/.test(t.slice(treeDir.length)))
    .filter((t) => !nodeOnly.some((d) => t.startsWith(`${d}/`)))
    .filter((t) => !t.startsWith(join(treeDir, 'test', 'node', sep)))
    .sort();

  if (tests.length === 0) {
    console.error(`No tests found under: ${treeDir}`);
    return 1;
  }

  await mkdir(outDir, { recursive: true });

  const entryPath = join(outDir, 'entry.js');
  const entryText = [
    `import ${JSON.stringify(join(thisDir, 'shim.js'))};`,
    ...tests.map((t) => `import ${JSON.stringify(t)};`),
    ''
  ].join('\n');

  await writeFile(entryPath, entryText);

  await esbuild.build({
    entryPoints: [entryPath],
    bundle:      true,
    format:      'esm',
    platform:    'browser',
    target:      'es2024',
    outfile:     join(outDir, 'bundle.js'),
    sourcemap:   'inline',
    logLevel:    'warning',
    define:      { 'process.env.NODE_ENV': '"test"' },
    alias:       { 'flan-tester': testerDir } // Same as Jest's `moduleNameMapper`.
  });

  await copyFile(join(thisDir, 'index.html'), join(outDir, 'index.html'));

  console.log(`Bundled ${tests.length} test file(s) into ${outDir}`);
  return 0;
}

exit(await main());
