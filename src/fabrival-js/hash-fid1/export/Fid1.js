import { BaseFabricValue, FabricBytes, FabricHash, FabricSymbol } from '@this/data-model';
import { Sha256 } from '@this/sha256';

import { ByteSink } from '#p/ByteSink';
import { Fid1Encoder } from '#p/Fid1Encoder';
import { StreamCollector } from '#p/StreamCollector';

/**
 * The `fid1` hash algorithm: SHA-256 over a tagged byte stream which encodes
 * a value unambiguously, as the manual's hashing page specifies (and, behind
 * it, the `labs` project's hash byte format). {@link Fid1.hash} is the
 * operation Flan's `.hash` and `.hashUsing(@fid1)` perform;
 * {@link Fid1.streamOf} exposes the byte stream itself, for checking an
 * implementation against the format's examples and fixtures.
 *
 * The private `Fid1Encoder` walks the value and feeds the stream to a SHA-256
 * hasher as it goes, through a `ByteSink`, which batches the small pieces in a
 * buffer and passes the large ones straight on; the stream as a whole is
 * built only by {@link Fid1.streamOf}.
 */
export class Fid1 {
  //
  // Static members
  //

  /**
   * @type {string} The algorithm name, whose symbol is the resulting hash's
   * tag.
   */
  static NAME = 'fid1';

  /** @type {FabricSymbol} The resulting hash's tag. */
  static #HASH_TAG = new FabricSymbol(Fid1.NAME);

  /**
   * Hashes a value.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricHash} The hash, tagged `fid1`.
   */
  static hash(value) {
    return new FabricHash(
      Fid1.#HASH_TAG, new FabricBytes(Fid1.digestOf(value)));
  }

  /**
   * Computes the digest of a value: the SHA-256 of its byte stream.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Uint8Array} The 32-byte digest.
   */
  static digestOf(value) {
    BaseFabricValue.mustBeValue(value);

    const sink = new ByteSink(Sha256);

    new Fid1Encoder(sink).encode(value);

    return sink.finish();
  }

  /**
   * Produces the byte stream which a value hashes over.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {Uint8Array} The bytes.
   */
  static streamOf(value) {
    BaseFabricValue.mustBeValue(value);

    const sink = new ByteSink(StreamCollector);

    new Fid1Encoder(sink).encode(value);

    return sink.finish();
  }

  static {
    Object.freeze(this);
  }
}
