/**
 * The `node` that builds the standalone `fvi` binary (see `build-sea.js`). It
 * is also the one copied into the binary, and it must have been compiled with
 * single-executable-application (SEA) support, which the Homebrew build of
 * Node (the one the prerequisites recommend on macOS) is not. So, when the
 * running Node lacks it, the build uses the official build of the same
 * version for the host platform and architecture, which `--fetch` downloads
 * from `nodejs.org` (checking its SHA-256 against the published sums) into a
 * given directory. Official builds are tarballs for macOS and Linux; a
 * Windows host needs a Node with SEA support on `PATH`.
 *
 * Fetching is the install step's job (`scripts/dev-install-deps`); the build
 * only looks. Usage:
 *
 * * `node sea-node.js --check <dist-dir>`: exits 0 if a Node for the build is
 *   at hand; otherwise prints a one-line description of what is missing and
 *   exits 1. Reaches nothing.
 * * `node sea-node.js --fetch <dist-dir>`: downloads the official build into
 *   `<dist-dir>` if it is needed and not there yet, and exits 0 when a Node
 *   for the build is at hand.
 *
 * Importable too: `build-sea.js` uses `findSeaNode()`.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, arch, config, execPath, exit, platform, version } from 'node:process';
import { fileURLToPath } from 'node:url';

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
 * Whether the running Node has SEA support. Official builds report the
 * configuration variable as `true` and a build configured without the
 * feature as `false`.
 *
 * @returns {boolean} Whether it does.
 */
function runningNodeHasSea() {
  return Reflect.get(config.variables, 'single_executable_application') !== false;
}

/**
 * Whether the running Node's version can make a single executable with
 * `node --build-sea`, which arrived in Node 25.5. The standalone binary is
 * built with, and holds a copy of, the running Node's version, so an older
 * one cannot build it, whichever build of that version it is.
 *
 * @returns {boolean} Whether it can.
 */
function runningNodeBuildsSea() {
  const [major, minor] = version.slice(1).split('.').map(Number);

  return (major > 25) || ((major === 25) && (minor >= 5));
}

/**
 * The official build that stands in for the running Node, by name (as in its
 * tarball's name) and by the path of its `node` once unpacked.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {{ name: string, nodePath: string }} The name and path.
 */
function officialBuild(distDir) {
  const name = `node-${version}-${platform}-${arch}`;

  return { name, nodePath: join(distDir, name, 'bin', 'node') };
}

/**
 * Finds a `node` with SEA support, without fetching anything: the running
 * one, if it has it; otherwise the official build of the same version, if it
 * has been downloaded into the given directory.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {Promise<string | null>} Path to the `node` executable, or `null`
 *   if the official build is needed and not there, or if the running Node's
 *   version cannot build a single executable at all.
 */
export async function findSeaNode(distDir) {
  if (!runningNodeBuildsSea()) {
    return null;
  } else if (runningNodeHasSea()) {
    return execPath;
  }

  const { nodePath } = officialBuild(distDir);

  return (await exists(nodePath)) ? nodePath : null;
}

/**
 * Describes what `findSeaNode()` found missing, for a prerequisite failure.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {string} The description.
 */
export function describeMissingSeaNode(distDir) {
  if (!runningNodeBuildsSea()) {
    return `Node 26 or later, for the standalone build (\`node --build-sea\`); `
      + `the running Node is ${version}`;
  }

  const { name } = officialBuild(distDir);

  return `${name} from nodejs.org, for the standalone build (in ${distDir})`;
}

/**
 * Downloads the official build of the running Node's version into the given
 * directory, unless the running Node has SEA support or the build is there
 * already.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {Promise<string>} Path to the `node` executable to build with.
 */
async function fetchSeaNode(distDir) {
  const found = await findSeaNode(distDir);

  if (found) {
    return found;
  } else if (!runningNodeBuildsSea()) {
    throw new Error(
      `Cannot build the standalone binary with Node ${version}: `
      + '`node --build-sea` needs Node 26 or later.');
  }

  const { name, nodePath } = officialBuild(distDir);

  console.log(`The running Node has no SEA support; fetching the official ${name}...`);

  const baseUrl = `https://nodejs.org/dist/${version}`;
  const tarName = `${name}.tar.gz`;
  const sums    = new TextDecoder().decode(await fetchBytes(`${baseUrl}/SHASUMS256.txt`));
  const sumLine = sums.split('\n').find((line) => line.endsWith(`  ${tarName}`));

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
  const [mode, distArg] = argv.slice(2);

  if (!((mode === '--check' || mode === '--fetch') && distArg)) {
    console.error('Usage: sea-node.js (--check | --fetch) <dist-dir>');
    return 2;
  }

  const distDir = resolve(distArg);

  if (mode === '--fetch') {
    await fetchSeaNode(distDir);
    return 0;
  }

  if (await findSeaNode(distDir)) {
    return 0;
  }

  console.log(describeMissingSeaNode(distDir));
  return 1;
}

if (resolve(argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  exit(await main());
}
