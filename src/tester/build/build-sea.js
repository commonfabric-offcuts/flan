/**
 * Builds the standalone `fvi` binary: bundles the CLI from a built JS tree
 * into one ES module with esbuild, and has Node build a single-executable
 * application (SEA) from it, which is a copy of a `node` binary with the
 * bundle injected, so it runs wherever that binary does, with no Node
 * installation. On macOS the result is re-signed (ad hoc), which the SEA
 * documentation requires after injection. Usage: `node build-sea.js
 * <tree-dir> <output-dir>`, where `<tree-dir>` is the built `fabrival-js`
 * tree under `out/` and `<output-dir>` receives the bundle (`fvi.bundle.mjs`),
 * the SEA configuration (`sea-config.json`), and the binary (`fvi`).
 *
 * The `node` that builds the SEA is also the one copied into it, and it must
 * have been compiled with SEA support, which the Homebrew build of Node (the
 * one the prerequisites recommend on macOS) is not. So, when the running Node
 * lacks it, this script downloads the official build of the same version for
 * the host platform and architecture from `nodejs.org` (checking its SHA-256
 * against the published sums), keeps it under `<output-dir>/node-dist/`, and
 * builds with that. Official builds are tarballs for macOS and Linux; a
 * Windows host needs a Node with SEA support on `PATH`.
 *
 * The CLI's `--version` reads its package manifest, which the binary does not
 * carry, so the bundle defines `FVI_VERSION` as the manifest's version at
 * build time; see `versionOf()` in the CLI.
 *
 * The build steps follow Node's single-executable-applications documentation
 * (<https://nodejs.org/api/single-executable-applications.html>).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, arch, config, execPath, exit, platform, version } from 'node:process';

import esbuild from 'esbuild';

/**
 * Whether a file exists.
 *
 * @param {string} path The path.
 * @returns {Promise<boolean>} Whether it exists.
 */
async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fetches a URL's body, or throws.
 *
 * @param {string} url The URL.
 * @returns {Promise<Uint8Array>} The body.
 */
async function fetchBytes(url) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Fetch failed: ${response.status} ${response.statusText}: ${url}`);
  }

  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Finds a `node` with SEA support to build with: the running one, if it has
 * it; otherwise the official build of the same version, downloaded (once)
 * into the given directory.
 *
 * @param {string} distDir Where to keep a downloaded Node.
 * @returns {Promise<string>} Path to the `node` executable.
 */
async function nodeForSea(distDir) {
  // Reported by official builds as `true` and, by a build configured without
  // the feature, as `false`.
  const hasSea = Reflect.get(config.variables, 'single_executable_application');

  if (hasSea !== false) {
    return execPath;
  }

  const name     = `node-${version}-${platform}-${arch}`;
  const nodePath = join(distDir, name, 'bin', 'node');

  if (await exists(nodePath)) {
    return nodePath;
  }

  console.log(`The running Node has no SEA support; fetching the official ${name}...`);

  const baseUrl  = `https://nodejs.org/dist/${version}`;
  const tarName  = `${name}.tar.gz`;
  const sums     = new TextDecoder().decode(await fetchBytes(`${baseUrl}/SHASUMS256.txt`));
  const sumLine  = sums.split('\n').find((line) => line.endsWith(`  ${tarName}`));

  if (!sumLine) {
    throw new Error(`No published checksum for ${tarName}.`);
  }

  const tarBytes = await fetchBytes(`${baseUrl}/${tarName}`);
  const actual   = createHash('sha256').update(tarBytes).digest('hex');

  if (actual !== sumLine.split(' ')[0]) {
    throw new Error(`Checksum mismatch for ${tarName}.`);
  }

  const tarPath = join(distDir, tarName);

  await mkdir(distDir, { recursive: true });
  await writeFile(tarPath, tarBytes);
  execFileSync('tar', ['-xzf', tarPath, '-C', distDir, `${name}/bin/node`],
    { stdio: 'inherit' });
  await rm(tarPath);

  return nodePath;
}

async function main() {
  const [treeDir, outDir] = argv.slice(2).map((p) => resolve(p));

  if (!(treeDir && outDir)) {
    console.error('Usage: build-sea.js <tree-dir> <output-dir>');
    return 2;
  }

  const fviDir     = join(treeDir, 'node_modules', '@this', 'fvi');
  const cliPath    = join(fviDir, 'bin', 'fvi.js');
  const manifest   = JSON.parse(await readFile(join(fviDir, 'package.json'), 'utf-8'));
  const bundlePath = join(outDir, 'fvi.bundle.mjs');
  const configPath = join(outDir, 'sea-config.json');
  const binaryPath = join(outDir, 'fvi');

  await mkdir(outDir, { recursive: true });

  await esbuild.build({
    entryPoints: [cliPath],
    bundle:      true,
    format:      'esm',
    platform:    'node',
    target:      'node26',
    outfile:     bundlePath,
    logLevel:    'warning',
    define:      { FVI_VERSION: JSON.stringify(manifest.version) }
  });

  const nodePath = await nodeForSea(join(outDir, 'node-dist'));

  // `node --build-sea` refuses to overwrite an existing output.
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
  return 0;
}

exit(await main());
