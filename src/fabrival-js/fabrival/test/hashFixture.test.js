/**
 * Checks the `labs` hash conformance fixture (the copy kept at
 * `conformance/labs/hash-fixture.json`, with `provenance.json`
 * beside it saying what was imported) in-process: for every entry whose
 * value this project can read, the `fid1` byte stream and digest must be
 * exactly the fixture's. The generated cases under `conformance/labs/
 * hashFixture/` check the same hashes through the CLI; this test sees the
 * byte stream itself, which a hash mismatch alone would not explain. The
 * entries skipped here are the ones `import-hash-fixture.js` skips, for the
 * same reasons (see its header).
 */

import { Fvj1Parser } from '@this/codec-fvj1';
import { FabrivalSyntaxError } from '@this/error';
import { Fabrival } from '@this/fabrival';
import { Fid1 } from '@this/hash-fid1';
import { Sha256 } from '@this/sha256';
import { LabsFixtures } from 'fabrival-tester/conformance/LabsFixtures.js';
import { CONFORMANCE_FILES } from 'fabrival-tester/conformance/generated/files.js';

/** @type {Set<string>} Tags of `labs` instance types; unknown tags here. */
const LABS_INSTANCE_TAGS = new Set(
  ['Link@1', 'Map@1', 'Set@1', 'Error@1', 'Problematic@1']);

/** @type {RegExp} The one refusal this project makes by design. */
const KNOWN_REFUSAL_REGEX = /`hash` must be non-empty\.$/;

const fixture    = LabsFixtures.fromFiles(CONFORMANCE_FILES, LabsFixtures.HASH);
const provenance = LabsFixtures.provenanceFromFiles(CONFORMANCE_FILES);

const hex = (bytes) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Says why an entry is skipped, or `null` if it is checked.
 *
 * @param {object} entry The fixture entry.
 * @returns {?string} The reason, or `null`.
 */
function skipReasonOf(entry) {
  if (entry.patches) {
    return 'patches';
  }

  for (const tag of entry.unclaimed ?? []) {
    if (!LABS_INSTANCE_TAGS.has(tag)) {
      return `unclaimed standard tag ${tag}`;
    }
  }

  try {
    Fvj1Parser.parseOne(entry.text);
  } catch (e) {
    if ((e instanceof FabrivalSyntaxError)
        && KNOWN_REFUSAL_REGEX.test(e.message)) {
      return 'refused by design';
    }
    throw e;
  }

  return null;
}

beforeAll(async () => {
  await Fabrival.init();
});

describe('hash fixture', () => {
  const checked = fixture.cases.filter((c) => skipReasonOf(c) === null);
  const skipped = fixture.cases.filter((c) => skipReasonOf(c) !== null);

  test('has the expected shape and skip count', () => {
    expect(fixture.cases.length).toBeGreaterThan(0);
    expect(fixture.cases.length)
      .toBe(provenance.files[LabsFixtures.HASH.name].cases);
    expect(skipped.length).toBe(18);
    expect(skipped.map((c) => skipReasonOf(c)).filter((r) => r !== 'patches'))
      .toStrictEqual(['refused by design', 'unclaimed standard tag Bytes@1']);
  });

  test.each(checked.map((c) => [c.name, c]))('%s', (name_unused, entry) => {
    const value  = Fvj1Parser.parseOne(entry.text);
    const stream = Fid1.streamOf(value);

    expect(hex(stream)).toBe(entry.hash.stream);
    expect(hex(Sha256.digest(stream))).toBe(entry.hash.digest);
    expect(hex(Fid1.digestOf(value))).toBe(entry.hash.digest);

    const hash = value.hashUsing('fid1');
    expect(hash.typeName).toBe('hash');
    expect(hash.tag.string).toBe('fid1');
    expect(hex(hash.bytes.value)).toBe(entry.hash.digest);
  });

  test('the `equals` notes hold: entries said to be equal hash alike', () => {
    const byName = new Map(fixture.cases.map((c) => [c.name, c]));

    for (const entry of fixture.cases) {
      if (entry.equals !== undefined) {
        expect(byName.get(entry.equals).hash.digest).toBe(entry.hash.digest);
      }
    }
  });
});
