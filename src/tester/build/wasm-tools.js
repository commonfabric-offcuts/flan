/**
 * The WASM tools that CI runs, `wasm-tools` and `wasmtime` (a developer
 * installs their own: see "WASM tooling" in `docs/development/building.md`): of
 * each, the release which `WasmToolsRelease` names, downloaded from the
 * project's GitHub release. The archive's SHA-256 is checked against the one in
 * `WasmToolsRelease`, which is checked in, and not against anything fetched
 * along with the archive. The platforms are those with a checksum there.
 * Usage:
 *
 * * `node wasm-tools.js --fetch <tool> <dir>`: downloads the tool's release for
 *   the host, and puts the tool into `<dir>`. An archive with another SHA-256
 *   is an error, and nothing is written. `.github/actions/setup` runs this.
 * * `node wasm-tools.js --digests <tool> <version>`: for changing the version
 *   (see "Updating the supported versions of Rust and the WASM tools" in
 *   `docs/development/building.md`): fetches each supported platform's archive
 *   of that release, checks that its SHA-256 is the one the GitHub release
 *   lists for it, and prints the version and the checksums for
 *   `WasmToolsRelease.js`.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, arch, exit, platform } from 'node:process';
import { fileURLToPath } from 'node:url';

import { WasmToolsRelease } from './WasmToolsRelease.js';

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
 * Downloads a tool's release for the host, and puts the tool into the given
 * directory. The archive is checked before anything is written.
 *
 * @param {WasmToolsRelease} release The release.
 * @param {string} dir The directory.
 */
async function fetchTool(release, dir) {
  const archive = release.archiveFor(platform, arch);

  if (archive === null) {
    throw new Error(release.unsupportedMessage(platform, arch));
  }

  const { name, archiveName, url, sha256 } = archive;

  console.log(`Fetching ${url}...`);

  const bytes = await fetchBytes(url);

  WasmToolsRelease.checkDigest(archiveName, sha256, sha256Of(bytes));

  const archivePath = join(dir, archiveName);

  await mkdir(dir, { recursive: true });
  await writeFile(archivePath, bytes);
  execFileSync('tar', ['-xf', archivePath, '-C', dir, '--strip-components=1',
    `${name}/${release.tool}`], { stdio: 'inherit' });
  await rm(archivePath);
}

/**
 * Prints what `WasmToolsRelease.js` is to have for the given version of a tool,
 * having fetched each supported platform's archive and checked its SHA-256
 * against the digest that GitHub lists for it.
 *
 * @param {WasmToolsRelease} release The release which is there now.
 * @param {string} version The version.
 */
async function printDigests(release, version) {
  const { tool } = release;
  const response = await fetch(
    `https://api.github.com/repos/bytecodealliance/${tool}/releases/tags/v${version}`);

  if (!response.ok) {
    throw new Error(
      `Cannot get the release v${version}: HTTP status ${response.status}.`);
  }

  /** @type {{ assets: Array<{ name: string, digest?: string }> }} */
  const listing = await response.json();
  const lines   = [];

  for (const key of release.platforms) {
    const [os, cpu] = key.split('-');
    const { archiveName, url } = release.namesFor(version, os, cpu);
    const listed = listing.assets.find((a) => a.name === archiveName);

    if (!listed?.digest?.startsWith('sha256:')) {
      throw new Error(`The release v${version} lists no SHA-256 for ${archiveName}.`);
    }

    const sha256 = sha256Of(await fetchBytes(url));

    WasmToolsRelease.checkDigest(
      archiveName, listed.digest.slice('sha256:'.length), sha256);
    lines.push(`    '${key}':\n      '${sha256}'`);
  }

  console.log(`new WasmToolsRelease('${tool}', '${version}', {\n${lines.join(',\n')}\n  });`);
}

async function main() {
  const [mode, tool, arg] = argv.slice(2);
  const release           = WasmToolsRelease.ofTool(tool);

  if (!((mode === '--fetch' || mode === '--digests') && release && arg)) {
    console.error('Usage: wasm-tools.js '
      + '(--fetch <tool> <dir> | --digests <tool> <version>), where <tool> is '
      + `one of ${WasmToolsRelease.ALL.map((r) => r.tool).join(', ')}`);
    return 2;
  }

  try {
    if (mode === '--fetch') {
      await fetchTool(release, resolve(arg));
    } else {
      await printDigests(release, arg);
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
