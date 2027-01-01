/**
 * The `wasm-tools` that CI runs (a developer installs their own: see "WASM
 * tooling" in `docs/development/building.md`): the release which
 * `WasmToolsRelease` names, downloaded from the `wasm-tools` project's GitHub
 * release. The archive's SHA-256 is checked against the one in
 * `WasmToolsRelease`, which is checked in, and not against anything fetched
 * along with the archive. The platforms are those with a checksum there.
 * Usage:
 *
 * * `node wasm-tools.js --fetch <dir>`: downloads the release for the host, and
 *   puts its `wasm-tools` into `<dir>`. An archive with another SHA-256 is an
 *   error, and nothing is written. `.github/actions/setup` runs this.
 * * `node wasm-tools.js --digests <version>`: for changing the version (see
 *   "Updating the supported versions of Rust and the WASM tools" in
 *   `docs/development/building.md`): fetches each supported platform's archive
 *   of that release, checks that its SHA-256 is the one the GitHub release
 *   lists for it, and prints the `VERSION` and `ARCHIVES` for
 *   `WasmToolsRelease.js`.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, arch, exit, platform } from 'node:process';
import { fileURLToPath } from 'node:url';

import { WasmToolsRelease } from './WasmToolsRelease.js';

/** Where the `wasm-tools` project's releases are, in GitHub's API. */
const RELEASES_API =
  'https://api.github.com/repos/bytecodealliance/wasm-tools/releases';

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
 * The SHA-256 of some bytes, in lowercase hex.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {string} The SHA-256.
 */
function sha256Of(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Downloads the release for the host, and puts its `wasm-tools` into the given
 * directory. The archive is checked before anything is written.
 *
 * @param {string} dir The directory.
 */
async function fetchWasmTools(dir) {
  const archive = WasmToolsRelease.archiveFor(platform, arch);

  if (archive === null) {
    throw new Error(WasmToolsRelease.unsupportedMessage(platform, arch));
  }

  const { name, archiveName, url, sha256 } = archive;

  console.log(`Fetching ${url}...`);

  const bytes = await fetchBytes(url);

  WasmToolsRelease.checkDigest(archiveName, sha256, sha256Of(bytes));

  const archivePath = join(dir, archiveName);

  await mkdir(dir, { recursive: true });
  await writeFile(archivePath, bytes);
  execFileSync('tar', ['-xzf', archivePath, '-C', dir, '--strip-components=1',
    `${name}/wasm-tools`], { stdio: 'inherit' });
  await rm(archivePath);
}

/**
 * Prints the `VERSION` and `ARCHIVES` of `WasmToolsRelease.js` for the given
 * version, having fetched each supported platform's archive and checked its
 * SHA-256 against the digest that GitHub lists for it.
 *
 * @param {string} version The version.
 */
async function printDigests(version) {
  const response = await fetch(`${RELEASES_API}/tags/v${version}`);

  if (!response.ok) {
    throw new Error(
      `Cannot get the release v${version}: HTTP status ${response.status}.`);
  }

  /** @type {{ assets: Array<{ name: string, digest?: string }> }} */
  const release = await response.json();
  const lines   = [];

  for (const key of WasmToolsRelease.PLATFORMS) {
    const [os, cpu] = key.split('-');
    const { archiveName, url } = WasmToolsRelease.namesFor(version, os, cpu);
    const listed = release.assets.find((a) => a.name === archiveName);

    if (!listed?.digest?.startsWith('sha256:')) {
      throw new Error(`The release v${version} lists no SHA-256 for ${archiveName}.`);
    }

    const sha256 = sha256Of(await fetchBytes(url));

    WasmToolsRelease.checkDigest(
      archiveName, listed.digest.slice('sha256:'.length), sha256);
    lines.push(`    '${key}':\n      '${sha256}'`);
  }

  console.log(`  static VERSION = '${version}';\n`);
  console.log(`  static ARCHIVES = Object.freeze({\n${lines.join(',\n')}\n  });`);
}

async function main() {
  const [mode, arg] = argv.slice(2);

  if (!((mode === '--fetch' || mode === '--digests') && arg)) {
    console.error(
      'Usage: wasm-tools.js (--fetch <dir> | --digests <version>)');
    return 2;
  }

  try {
    if (mode === '--fetch') {
      await fetchWasmTools(resolve(arg));
    } else {
      await printDigests(arg);
    }
  } catch (e) {
    console.error((e instanceof Error) ? e.message : String(e));
    return 1;
  }

  return 0;
}

if (resolve(argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  exit(await main());
}
