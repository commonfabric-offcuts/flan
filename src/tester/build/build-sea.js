/**
 * Builds the standalone binaries of the command-line tools, `fvi` and `flan`:
 * bundles each CLI from a built JS tree
 * into one ES module with esbuild, and has Node build a single-executable
 * application (SEA) from it, which is a copy of a `node` binary with the
 * bundle injected, so it runs wherever that binary does, with no Node
 * installation. On macOS the result is re-signed (ad hoc), which the SEA
 * documentation requires after injection. Usage: `node build-sea.js
 * <tree-dir> <output-dir>`, where `<tree-dir>` is the built `flan-js`
 * tree under `out/` and `<output-dir>` receives, per tool, the bundle
 * (`fvi.bundle.mjs`), the SEA configuration (`fvi-sea-config.json`), and the
 * binary (`fvi`).
 *
 * The `node` that builds the SEA is also the one copied into it: the official
 * build of the one version of Node that `SeaNodeRelease` names, whatever Node
 * runs this script (which only bundles, and then runs that `node`). It must
 * already be in `<output-dir>/node-dist/`, where `scripts/dev-install-deps`
 * puts it; this script reaches no network, and fails with a prerequisite
 * message if it is not there.
 *
 * The CLI's `--version` reads its package manifest, which the binary does not
 * carry, so the bundle defines `FVI_VERSION` (or `FLAN_VERSION`) as the
 * manifest's version at build time; see `versionOf()` in each CLI.
 *
 * The build steps follow Node's single-executable-applications documentation
 * (<https://nodejs.org/api/single-executable-applications.html>).
 */

import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, exit, platform } from 'node:process';

import { SeaNodeRelease } from './SeaNodeRelease.js';
import { describeMissingSeaNode, findSeaNode } from './sea-node.js';
import esbuild from 'esbuild';

async function main() {
  const [treeDir, outDir] = argv.slice(2).map((p) => resolve(p));

  if (!(treeDir && outDir)) {
    console.error('Usage: build-sea.js <tree-dir> <output-dir>');
    return 2;
  }

  const distDir  = join(outDir, 'node-dist');
  const nodePath = await findSeaNode(distDir);

  if (!nodePath) {
    console.error('Missing development dependencies:');
    console.error(`  * ${describeMissingSeaNode(distDir)}`);
    console.error('Run scripts/dev-install-deps first.');
    return 1;
  }

  await mkdir(outDir, { recursive: true });

  for (const tool of TOOLS) {
    await buildTool(tool, treeDir, outDir, nodePath);
  }

  return 0;
}


/**
 * @type {ReadonlyArray<string>} The command-line tools, each with its CLI at
 * `bin/<name>.js` in its package (see `TOOL_PACKAGES`), built as
 * `<output-dir>/<name>`.
 */
const TOOLS = Object.freeze(['fvi', 'flan']);

/**
 * @type {Readonly<Record<string, string>>} The package of each tool whose
 * package is not named for it.
 */
const TOOL_PACKAGES = Object.freeze({ flan: 'flan-cmd' });

/**
 * Bundles one tool's CLI and builds its single-executable binary. The bundle
 * defines `<TOOL>_VERSION` (`FVI_VERSION`, `FLAN_VERSION`) as the tool's
 * manifest version.
 *
 * @param {string} tool The tool's name.
 * @param {string} treeDir The built JS tree.
 * @param {string} outDir Where the bundle, configuration, and binary go.
 * @param {string} nodePath The Node binary to build with.
 */
async function buildTool(tool, treeDir, outDir, nodePath) {
  const packageName = TOOL_PACKAGES[tool] ?? tool;
  const toolDir    = join(treeDir, 'node_modules', '@this', packageName);
  const cliPath    = join(toolDir, 'bin', `${tool}.js`);
  const manifest   = JSON.parse(await readFile(join(toolDir, 'package.json'), 'utf-8'));
  const bundlePath = join(outDir, `${tool}.bundle.mjs`);
  const configPath = join(outDir, `${tool}-sea-config.json`);
  const binaryPath = join(outDir, tool);
  const versionKey = `${tool.toUpperCase()}_VERSION`;

  await esbuild.build({
    entryPoints: [cliPath],
    bundle:      true,
    format:      'esm',
    platform:    'node',
    target:      `node${SeaNodeRelease.VERSION.slice(1)}`,
    outfile:     bundlePath,
    logLevel:    'warning',
    define:      { [versionKey]: JSON.stringify(manifest.version) }
  });

  // `node --build-sea` fails rather than overwrite an existing output.
  await rm(binaryPath, { force: true });

  await writeFile(configPath, JSON.stringify({
    main:                          bundlePath,
    output:                        binaryPath,
    mainFormat:                    'module',
    disableExperimentalSEAWarning: true,
    useCodeCache:                  true
  }, null, 2));

  execFileSync(nodePath, [`--build-sea=${configPath}`], { stdio: 'inherit' });

  if (platform === 'darwin') {
    execFileSync('codesign', ['--sign', '-', binaryPath], { stdio: 'inherit' });
  }

  const { size } = await stat(binaryPath);

  console.log(`Built ${binaryPath} (${Math.round(size / 1048576)} MiB)`);
}

exit(await main());
