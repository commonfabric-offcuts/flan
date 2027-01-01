/**
 * The `labs` side of the hashing comparison, under Deno: imports `labs`
 * modules by path from a `labs` checkout, makes each case's values from its
 * plain data (numbers, strings, booleans, `null`, arrays, and plain objects
 * as they are; a `Uint8Array` as a `FabricBytes` and a `HashData` as a
 * `FabricHash`, both from `base/data-model/src/fabric-primitives/`; a
 * `bigint` as it is), hashes them with `ValueHasher.computeHash()` (from
 * `base/data-model/src/value-hash/ValueHasher.ts`), and times Deno's own
 * `node:crypto` hasher and the SHA-256 backends of `base/content-hash/src/`
 * (`denoImplementation.sha256()`; the incremental hasher of
 * `denoImplementation.createHasher()`, fed once; `sha256Wasm()`; and
 * `sha256Noble()`). Prints the result of `HashCompareSide`'s `digests()` or
 * `times()` to stdout, as JSON. It writes nothing. `compare-labs.js` runs
 * this, with Deno's working directory and configuration those of `labs`'
 * `base/data-model` member, so that the imports of the `labs` modules resolve
 * through that member's import map; it is not meant to be run by hand.
 *
 * Usage: `deno run ... compare-labs-deno.js <labs-dir> (digests | times)
 * [--time=<ms>] [--only=<text>]`.
 */

import { createHash } from 'node:crypto';

import { HashCompareCase } from './HashCompareCase.js';
import { HashCompareSide } from './HashCompareSide.js';
import { HashData } from './HashData.js';

/** @type {*} Deno's namespace, which only Deno has. */
const Deno = globalThis.Deno;

const [labsDir, mode, ...rest] = Deno.args;
const time = Number(rest.find((a) => a.startsWith('--time='))
  ?.slice('--time='.length) ?? 1000);
const only = rest.find((a) => a.startsWith('--only='))
  ?.slice('--only='.length) ?? '';

if ((labsDir === undefined) || !['digests', 'times'].includes(mode)
    || !(time > 0)) {
  console.error('Usage: compare-labs-deno.js <labs-dir> (digests | times) '
    + '[--time=<ms>] [--only=<text>]');
  Deno.exit(2);
}

/**
 * Imports a module of the `labs` checkout by its path within it.
 *
 * @param {string} path The path, relative to the checkout.
 * @returns {Promise<*>} The module.
 */
function importLabs(path) {
  return import(new URL(`${labsDir}/${path}`, 'file:///').href);
}

const { ValueHasher } =
  await importLabs('base/data-model/src/value-hash/ValueHasher.ts');
const { FabricBytes, FabricHash } =
  await importLabs('base/data-model/src/fabric-primitives/index.ts');
// What `labs` uses under Deno: WASM for an input of up to 192 bytes, and
// `node:crypto` for a longer one. It is `null` without `node:crypto`; Deno has
// it.
const { denoImplementation } =
  await importLabs('base/content-hash/src/sha256-deno.ts');
const { sha256Noble } =
  await importLabs('base/content-hash/src/sha256-noble.ts');
const { initWasm, sha256Wasm } =
  await importLabs('base/content-hash/src/sha256-wasm.ts');

await initWasm();

// `denoImplementation` hashes a short input with `node:crypto` until its WASM
// is ready. It asks for that at the first short input, and learns that it is
// ready only when the event loop runs, which it does not do while we time
// things. So we hash a short input now, and let the event loop run, to time
// `labs` as it is in a process which has run for a moment.
denoImplementation.sha256(new Uint8Array(1));
await new Promise((resolve) => {
  setTimeout(resolve, 0);
});

/**
 * Makes a `labs` value from plain data. An array's holes stay holes.
 *
 * @param {*} data The data.
 * @returns {*} The value.
 */
function valueOf(data) {
  if ((data === null) || (typeof data !== 'object')) {
    return data;
  } else if (data instanceof Uint8Array) {
    return new FabricBytes(data);
  } else if (data instanceof HashData) {
    return new FabricHash(data.bytes, data.tag);
  } else if (Array.isArray(data)) {
    return data.map(valueOf);
  }

  return Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k, valueOf(v)]));
}

const side = new HashCompareSide({
  runtime:  `labs on deno ${Deno.version.deno} (V8 ${Deno.version.v8})`,
  valueOf,
  digestOf: (value) => ValueHasher.computeHash(value).bytes,
  backends: [
    {
      name:   'node-crypto-hasher',
      digest: (b) => createHash('sha256').update(b).digest()
    },
    { name: 'labs-one-shot', digest: (b) => denoImplementation.sha256(b) },
    {
      name:   'labs-hasher',
      digest: (b) => {
        const hasher = denoImplementation.createHasher();

        hasher.update(b);
        return hasher.digest();
      }
    },
    { name: 'labs-wasm', digest: (b) => sha256Wasm(b) },
    { name: 'labs-noble', digest: (b) => sha256Noble(b) }
  ]
});

const cases  = HashCompareCase.select(HashCompareCase.all(), only);
const result = (mode === 'digests')
  ? side.digests(cases)
  : side.times(cases, time);

console.log(JSON.stringify(result));
