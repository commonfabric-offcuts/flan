import { FabrivalArgumentError } from '@this/error';
import { Sha256 } from '@this/sha256';

import { BaseHasher } from '#p/BaseHasher';
import { NobleHasher } from '#p/NobleHasher';
import { NodeHasher } from '#p/NodeHasher';

const hex = (bytes) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));

// FIPS 180-4 / NIST example vectors (SHA256.pdf, and the SHA-2 test
// vectors), plus the empty message.
const VECTORS = [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  [
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  ],
  [
    'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
    'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1'
  ],
  ['a'.repeat(1000000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0']
];

// The implementations to test on their own: both, where both are available.
const IMPLEMENTATIONS = [
  { name: 'node', Hasher: NodeHasher },
  { name: 'noble', Hasher: NobleHasher }
].filter(({ name }) => (name !== 'node') || NodeHasher.isAvailable);

describe('Sha256', () => {
  const isNode = Boolean(globalThis.process?.versions?.node);

  // Under Node the implementation is chosen as `Sha256` loads, so this runs
  // before the `init()` below; elsewhere, other suites of the bundle may
  // have run `init()` already, so readiness before it is not observable.
  test('is ready without `init()` under Node', () => {
    if (isNode) {
      expect(Sha256.implementationName).toBe('node');
    }
  });

  describe('once initialized', () => {
    beforeAll(async () => {
      await Sha256.init();
    });

    test('`init()` returns the same promise every time', () => {
      expect(Sha256.init()).toBeInstanceOf(Promise);
      expect(Sha256.init()).toBe(Sha256.init());
    });

    test('picks `node:crypto` under Node and Noble elsewhere', () => {
      expect(NodeHasher.isAvailable).toBe(isNode);
      expect(Sha256.implementationName).toBe(isNode ? 'node' : 'noble');
      expect(Sha256.create()).toBeInstanceOf(isNode ? NodeHasher : NobleHasher);
    });

    test.each(VECTORS)('digests the FIPS vector %.20s', (text, want) => {
      expect(hex(Sha256.digest(ascii(text)))).toBe(want);
    });

    test('yields a plain `Uint8Array`', () => {
      const digest = Sha256.digest(ascii('abc'));

      expect(digest).toBeInstanceOf(Uint8Array);
      expect(Object.getPrototypeOf(digest)).toBe(Uint8Array.prototype);
      expect(digest.length).toBe(32);
    });

    test('rejects a non-byte-array', () => {
      expect(() => Sha256.digest('abc')).toThrow(FabrivalArgumentError);
      expect(() => Sha256.create().update([1, 2]))
        .toThrow(FabrivalArgumentError);
    });
  });
});

describe.each(IMPLEMENTATIONS)('$name implementation', ({ name, Hasher }) => {
  test('names itself', () => {
    expect(Hasher.IMPLEMENTATION_NAME).toBe(name);
  });

  test.each(VECTORS)('digests the FIPS vector %.20s', (text, want) => {
    expect(hex(new Hasher().update(ascii(text)).digest())).toBe(want);
  });

  test('digests the same whether fed at once or in pieces', () => {
    const text   = VECTORS[3][0];
    const want   = VECTORS[3][1];
    const hasher = new Hasher();

    for (let at = 0; at < text.length; at += 7) {
      expect(hasher.update(ascii(text.slice(at, at + 7)))).toBe(hasher);
    }
    hasher.update(new Uint8Array(0));

    expect(hex(hasher.digest())).toBe(want);
  });

  test('yields a plain `Uint8Array` and takes its digest only once', () => {
    const hasher = new Hasher().update(ascii('abc'));
    const digest = hasher.digest();

    expect(Object.getPrototypeOf(digest)).toBe(Uint8Array.prototype);
    expect(hex(digest)).toBe(VECTORS[1][1]);
    expect(() => hasher.digest()).toThrow(FabrivalArgumentError);
    expect(() => hasher.update(ascii('x'))).toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(hasher)).toBe(true);
  });
});

describe('BaseHasher', () => {
  test('is abstract', () => {
    expect(() => new BaseHasher()).toThrow(FabrivalArgumentError);
  });
});
