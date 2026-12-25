import { FlanArgError } from '@this/error';
import { Sha256 } from '@this/sha256';

import { NobleHasher } from '#p/NobleHasher';
import { NodeHasher } from '#p/NodeHasher';

const hex = (bytes) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));

// The vectors of DI Management's "Test vectors for SHA-1, SHA-2 and SHA-3"
// (https://www.di-mgt.com.au/sha_testvectors.html), all but its longest: the
// empty message, `"abc"` and the 448-bit message (also the two of NIST's
// SHA-256 example, `SHA256.pdf`), the 896-bit message, and a million `a`s.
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

describe('NodeHasher', () => {
  test('takes more bytes at once than its library does', () => {
    if (!NodeHasher.isAvailable) {
      return;
    }

    for (const size of [9, 10, 11, 20, 25]) {
      const bytes = Uint8Array.from({ length: size }, (_unused, i) => i);
      const node  = new NodeHasher();
      const noble = new NobleHasher();

      NodeHasher._testing_withMaxUpdate(10, () => node.update(bytes));
      noble.update(bytes);

      expect(hex(node.digest())).toBe(hex(noble.digest()));
    }
  });
});

describe('Sha256', () => {
  const isNode = Boolean(globalThis.process?.versions?.node);

  // Under Node, `Sha256` chooses the implementation as it loads, so this runs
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

    test('digests in one call as an incremental hasher does', () => {
      for (const size of [0, 1, 64, 65, 5000]) {
        const bytes = Uint8Array.from({ length: size }, (_unused, i) => i);

        expect(hex(Sha256.digest(bytes)))
          .toBe(hex(Sha256.create().update(bytes).digest()));
      }
    });

    test('yields a plain `Uint8Array`', () => {
      const digest = Sha256.digest(ascii('abc'));

      expect(digest).toBeInstanceOf(Uint8Array);
      expect(Object.getPrototypeOf(digest)).toBe(Uint8Array.prototype);
      expect(digest.length).toBe(32);
    });

    test('throws an argument error for a non-byte-array', () => {
      // @ts-expect-error: a string for a `Uint8Array`, on purpose
      expect(() => Sha256.digest('abc')).toThrow(FlanArgError);
      // @ts-expect-error: an array of numbers for a `Uint8Array`, on purpose
      expect(() => Sha256.create().update([1, 2]))
        .toThrow(FlanArgError);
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

  test('digests in one call (`digestOf()`) as an instance does', () => {
    // Sizes around SHA-256's 64-byte block and its 56-byte padding limit,
    // and larger ones.
    for (const size of [0, 1, 55, 56, 63, 64, 65, 1000, 4096, 100_003]) {
      const bytes = Uint8Array.from({ length: size }, (_unused, i) => i * 7);
      const want  = hex(new Hasher().update(bytes).digest());

      expect(hex(Hasher.digestOf(bytes))).toBe(want);
      expect(hex(Hasher.digestOf(bytes.subarray(0)))).toBe(want);
    }

    for (const [text, want] of VECTORS) {
      expect(hex(Hasher.digestOf(ascii(text)))).toBe(want);
    }
  });

  test('yields a plain `Uint8Array` of its own from `digestOf()`', () => {
    const first  = Hasher.digestOf(ascii('abc'));
    const second = Hasher.digestOf(ascii('abc'));

    expect(Object.getPrototypeOf(first)).toBe(Uint8Array.prototype);
    expect(first.length).toBe(32);
    expect(first.byteOffset).toBe(0);
    expect(first.buffer.byteLength).toBe(32);
    first.fill(0);
    expect(hex(second)).toBe(VECTORS[1][1]);
  });

  test('yields a plain `Uint8Array` and takes its digest only once', () => {
    const hasher = new Hasher().update(ascii('abc'));
    const digest = hasher.digest();

    expect(Object.getPrototypeOf(digest)).toBe(Uint8Array.prototype);
    expect(hex(digest)).toBe(VECTORS[1][1]);
    expect(() => hasher.digest()).toThrow(FlanArgError);
    expect(() => hasher.update(ascii('x'))).toThrow(FlanArgError);
    expect(Object.isFrozen(hasher)).toBe(true);
  });
});
