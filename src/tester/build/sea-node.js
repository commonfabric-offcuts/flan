/**
 * The `node` that builds the standalone `fvi` and `flan` binaries (see
 * `build-sea.js`), which is also the one copied into each: the official build
 * of the one version of Node that `SeaNodeRelease` names, whatever Node is
 * running. So a binary does not depend on the Node of whoever builds it, and
 * one build of Node both prepares the application and holds it, as Node
 * requires of an application with a code cache. (It has to be an official build
 * in any case: the binary's Node must have been compiled with
 * single-executable-application (SEA) support, which the Homebrew build of
 * Node, the one the prerequisites recommend on macOS, is not.)
 *
 * `--fetch` downloads the build for the host platform and architecture from
 * `nodejs.org` into a given directory, and checks the archive's SHA-256
 * against the one in `SeaNodeRelease`, which is checked in, and not against
 * anything fetched along with the archive. The platforms are those with a
 * checksum there.
 *
 * Fetching is the install step's job (`scripts/dev-install-deps`); the build
 * only looks. Usage:
 *
 * * `node sea-node.js --check <dist-dir>`: exits 0 if the Node for the build
 *   is at hand; otherwise prints a one-line description of what is missing
 *   and exits 1. Reaches nothing.
 * * `node sea-node.js --fetch <dist-dir>`: downloads the official build into
 *   `<dist-dir>` if it is not there yet, and exits 0 when the Node for the
 *   build is at hand.
 *
 * Importable too: `build-sea.js` uses `findSeaNode()`.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, arch, exit, platform } from 'node:process';
import { fileURLToPath } from 'node:url';

import { SeaNodeRelease } from './SeaNodeRelease.js';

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
 * The official build for the host, by name and by the path of its `node`
 * once unpacked, with its archive's name and SHA-256.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {?{ name: string, archiveName: string, sha256: string, nodePath:
 *   string }} The build, or `null` if the standalone build does not support
 *   the host's platform.
 */
function hostBuild(distDir) {
  const archive = SeaNodeRelease.archiveFor(platform, arch);

  return (archive === null)
    ? null
    : { ...archive, nodePath: join(distDir, archive.name, 'bin', 'node') };
}

/**
 * Finds the `node` of the standalone build, without fetching anything: the
 * official build for the host, if it has been downloaded into the given
 * directory.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {Promise<string | null>} Path to the `node` executable, or `null`
 *   if it is not there, or if the standalone build does not support the
 *   host's platform.
 */
export async function findSeaNode(distDir) {
  const build = hostBuild(distDir);

  return ((build !== null) && await exists(build.nodePath))
    ? build.nodePath
    : null;
}

/**
 * Describes what `findSeaNode()` found missing, for a prerequisite failure.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {string} The description.
 */
export function describeMissingSeaNode(distDir) {
  const build = hostBuild(distDir);

  if (build === null) {
    return `a Node for the standalone build: there is none for `
      + `${platform}-${arch} (${SeaNodeRelease.PLATFORMS.join(', ')})`;
  }

  return `${build.name} from nodejs.org, for the standalone build (in ${distDir})`;
}

/**
 * Downloads the official build for the host into the given directory, unless
 * it is there already. The archive is checked before anything is written.
 *
 * @param {string} distDir Where downloaded builds are kept.
 * @returns {Promise<string>} Path to the `node` executable to build with.
 */
async function fetchSeaNode(distDir) {
  const found = await findSeaNode(distDir);

  if (found) {
    return found;
  }

  const build = hostBuild(distDir);

  if (build === null) {
    throw new Error(SeaNodeRelease.unsupportedMessage(platform, arch));
  }

  const { name, archiveName, sha256, nodePath } = build;

  console.log(`Fetching the official ${name}, for the standalone build...`);

  const bytes =
    await fetchBytes(`${SeaNodeRelease.BASE_URL}/${archiveName}`);

  SeaNodeRelease.checkDigest(
    archiveName, sha256, createHash('sha256').update(bytes).digest('hex'));

  const archivePath = join(distDir, archiveName);

  await mkdir(distDir, { recursive: true });
  await writeFile(archivePath, bytes);
  execFileSync('tar', ['-xzf', archivePath, '-C', distDir, `${name}/bin/node`],
    { stdio: 'inherit' });
  await rm(archivePath);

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
    try {
      await fetchSeaNode(distDir);
    } catch (e) {
      console.error((e instanceof Error) ? e.message : String(e));
      return 1;
    }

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
