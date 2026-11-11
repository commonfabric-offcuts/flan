/**
 * The fabrival side of the hashing comparison with `labs`, under Node:
 * makes each case's values from its plain data with `documents.js`'s
 * `valueFrom()`, hashes them with `.hashUsing('fid1')`, and times the SHA-256
 * backends it has here (`Sha256.digest()`, and `node:crypto`'s one-shot
 * `hash()` and its hasher). Prints the result of `HashCompareSide`'s
 * `digests()` or `times()` to stdout, as JSON. `compare-labs.js` runs this;
 * it is not meant to be run by hand.
 *
 * Usage: `node compare-labs-node.js <tree-dir> (digests | times)
 * [--time=<ms>] [--only=<text>]`.
 */

import { createHash, hash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { argv, exit, stdout, version, versions } from 'node:process';
import { pathToFileURL } from 'node:url';

import { HashCompareCase } from './HashCompareCase.js';
import { HashCompareSide } from './HashCompareSide.js';
import { valueFrom } from './documents.js';

const [treeArg, mode, ...rest] = argv.slice(2);
const time = Number(rest.find((a) => a.startsWith('--time='))
  ?.slice('--time='.length) ?? 1000);
const only = rest.find((a) => a.startsWith('--only='))
  ?.slice('--only='.length) ?? '';

if ((treeArg === undefined) || !['digests', 'times'].includes(mode)
    || !(time > 0)) {
  console.error('Usage: compare-labs-node.js <tree-dir> (digests | times) '
    + '[--time=<ms>] [--only=<text>]');
  exit(2);
}

const library = await import(pathToFileURL(join(resolve(treeArg),
  'node_modules', '@this', 'fabrival', 'index.js')).href);

await library.Fabrival.init();

const side = new HashCompareSide({
  runtime:  `fabrival on node ${version} (V8 ${versions.v8})`,
  valueOf:  (data) => valueFrom(library, data),
  digestOf: (value) => value.hashUsing('fid1').bytes.value,
  backends: [
    { name: 'fabrival-Sha256', digest: (b) => library.Sha256.digest(b) },
    { name: 'node-crypto-one-shot', digest: (b) => hash('sha256', b, 'buffer') },
    {
      name:   'node-crypto-hasher',
      digest: (b) => createHash('sha256').update(b).digest()
    }
  ]
});

const cases  = HashCompareCase.select(HashCompareCase.all(), only);
const result = (mode === 'digests')
  ? side.digests(cases)
  : side.times(cases, time);

stdout.write(`${JSON.stringify(result)}\n`);
