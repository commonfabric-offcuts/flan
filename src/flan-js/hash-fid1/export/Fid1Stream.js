import { BaseFabricValue } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Sha256 } from '@this/sha256';

import { ByteSink } from '#p/ByteSink';
import { Fid1Encoder } from '#p/Fid1Encoder';
import { StreamCollector } from '#p/StreamCollector';

/**
 * The `fid1` byte stream as a part for another hash algorithm to build on, with
 * the two things such an algorithm adds to it: a prefix, bytes fed before the
 * value's stream, which sets the algorithm's digests apart from those of
 * `fid1`; and identity, the encoding of an identity-bearing object, which the
 * `fid1` stream does not have, and with it that of a string with a split
 * surrogate pair. `@this/hash-flan`'s `FlanHash` is made of this. With no
 * prefix and without identity, the stream and the digest are `Fid1`'s own.
 *
 * With identity, an `iota` is fed as the tag byte `80` and its sequence
 * number as an integer payload (as an `int`'s is, after its tag byte), and an
 * `object` as the tag byte `81` and then its `iota`, so encoded. Neither
 * byte is one the hash byte format assigns. And a split surrogate pair is the
 * three bytes of each half, which that format never makes, since to it the two
 * are the pair.
 */
export class Fid1Stream {
  //
  // Static members
  //

  /**
   * Computes the SHA-256 digest of a prefix followed by a value's stream.
   *
   * @param {BaseFabricValue} value The value.
   * @param {Uint8Array} prefix The bytes fed before the stream, possibly
   *   none.
   * @param {boolean} identity Whether an identity-bearing object is fed
   *   (else it is a runtime error, as in `fid1`).
   * @returns {Uint8Array} The 32-byte digest.
   */
  static digestOf(value, prefix, identity) {
    return Fid1Stream.#feed(new ByteSink(Sha256), value, prefix, identity);
  }

  /**
   * Produces the bytes digested by {@link Fid1Stream.digestOf}: the prefix
   * followed by the value's stream.
   *
   * @param {BaseFabricValue} value The value.
   * @param {Uint8Array} prefix The bytes fed before the stream, possibly
   *   none.
   * @param {boolean} identity Whether an identity-bearing object is fed.
   * @returns {Uint8Array} The bytes.
   */
  static streamOf(value, prefix, identity) {
    return Fid1Stream.#feed(
      new ByteSink(StreamCollector), value, prefix, identity);
  }

  /**
   * Feeds a prefix and a value's stream to a sink, and finishes it.
   *
   * @param {ByteSink} sink The sink.
   * @param {BaseFabricValue} value The value.
   * @param {Uint8Array} prefix The prefix.
   * @param {boolean} identity Whether an identity-bearing object is fed.
   * @returns {Uint8Array} What the sink made.
   */
  static #feed(sink, value, prefix, identity) {
    BaseFabricValue.mustBeValue(value);

    if (!(prefix instanceof Uint8Array)) {
      throw FlanArgError.mustBe('prefix', 'Uint8Array');
    } else if (typeof identity !== 'boolean') {
      throw FlanArgError.mustBe('identity', 'boolean');
    }

    sink.appendBytes(prefix);
    new Fid1Encoder(sink, identity).encode(value);

    return sink.finish();
  }

  static {
    Object.freeze(this);
  }
}
