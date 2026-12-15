/**
 * The Tree-sitter CLI binary that the editor tooling runs. The editor
 * tooling's `npm` tree pins the `tree-sitter-cli` package, which holds no
 * binary: its install script downloads one, checking nothing, and no install
 * script is run here. In its place, this downloads the same release asset
 * for the host platform and architecture from the Tree-sitter project's
 * GitHub release of the package's version, and checks the asset's SHA-256
 * against the one in `TreeSitterCliRelease`, which is checked in, and not
 * against anything fetched along with it. The platforms are those with a
 * checksum there.
 *
 * Fetching is the install step's job (`scripts/dev-install-deps`). Usage:
 *
 * * `node tree-sitter-cli.js --fetch <package-dir>`: downloads the binary
 *   into `<package-dir>` (the installed `tree-sitter-cli` package's
 *   directory), as `tree-sitter`, and exits 0 once it is there. A package
 *   of another version than `TreeSitterCliRelease` has the checksums of, or
 *   an asset with another SHA-256, is an error, and nothing is written.
 * * `node tree-sitter-cli.js --digests <version>`: for changing the version
 *   (see "The Tree-sitter CLI" in `docs/development/building.md`): fetches
 *   each supported platform's asset of that release, checks that its SHA-256
 *   is the one the GitHub release lists for it, and prints the `VERSION` and
 *   `ASSETS` for `TreeSitterCliRelease.js`.
 */

import { createHash } from 'node:crypto';
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, arch, exit, platform } from 'node:process';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { TreeSitterCliRelease } from './TreeSitterCliRelease.js';

/** Where the Tree-sitter project's releases are, in GitHub's API. */
const RELEASES_API =
  'https://api.github.com/repos/tree-sitter/tree-sitter/releases';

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
 * Downloads the binary for the host into the installed `tree-sitter-cli`
 * package's directory. The asset is checked before anything is written, and
 * the binary is written under another name and then renamed, so that an
 * interrupted install leaves no partial `tree-sitter`.
 *
 * @param {string} packageDir The installed package's directory.
 */
async function fetchTreeSitterCli(packageDir) {
  const manifest =
    JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf-8'));

  TreeSitterCliRelease.checkVersion(manifest.version);

  const asset = TreeSitterCliRelease.assetFor(platform, arch);

  if (asset === null) {
    throw new Error(TreeSitterCliRelease.unsupportedMessage(platform, arch));
  }

  const { assetName, sha256 } = asset;
  const url = `${TreeSitterCliRelease.BASE_URL}/${assetName}`;

  console.log(`Fetching ${url}...`);

  const bytes = await fetchBytes(url);

  TreeSitterCliRelease.checkDigest(assetName, sha256, sha256Of(bytes));

  const binaryPath = join(packageDir, 'tree-sitter');
  const partPath = `${binaryPath}.part`;

  await rm(partPath, { force: true });
  await writeFile(partPath, gunzipSync(bytes));
  await chmod(partPath, 0o755);
  await rename(partPath, binaryPath);
}

/**
 * Prints the `VERSION` and `ASSETS` of `TreeSitterCliRelease.js` for the
 * given version, having fetched each supported platform's asset and checked
 * its SHA-256 against the digest that GitHub lists for it.
 *
 * @param {string} version The version, as the package names it.
 */
async function printDigests(version) {
  const response = await fetch(`${RELEASES_API}/tags/v${version}`);

  if (!response.ok) {
    throw new Error(
      `Cannot get the release v${version}: HTTP status ${response.status}.`);
  }

  /**
   * @type {{ assets: Array<{ name: string, digest?: string,
   *   browser_download_url: string }> }}
   */
  const release = await response.json();
  const lines = [];

  for (const key of TreeSitterCliRelease.PLATFORMS) {
    const [os, cpu] = key.split('-');
    const asset = TreeSitterCliRelease.assetFor(os, cpu);
    const assetName = asset?.assetName;
    const listed = release.assets.find((a) => a.name === assetName);

    if (!listed?.digest?.startsWith('sha256:')) {
      throw new Error(`The release v${version} lists no SHA-256 for ${assetName}.`);
    }

    const sha256 = sha256Of(await fetchBytes(listed.browser_download_url));

    TreeSitterCliRelease.checkDigest(
      listed.name, listed.digest.slice('sha256:'.length), sha256);
    lines.push(`    '${key}':\n      '${sha256}'`);
  }

  console.log(`  static VERSION = '${version}';\n`);
  console.log(`  static ASSETS = Object.freeze({\n${lines.join(',\n')}\n  });`);
}

async function main() {
  const [mode, arg] = argv.slice(2);

  if (!((mode === '--fetch' || mode === '--digests') && arg)) {
    console.error(
      'Usage: tree-sitter-cli.js (--fetch <package-dir> | --digests <version>)');
    return 2;
  }

  try {
    if (mode === '--fetch') {
      await fetchTreeSitterCli(resolve(arg));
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
