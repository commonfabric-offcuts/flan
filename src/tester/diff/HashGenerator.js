import { BaseGenerator } from './BaseGenerator.js';
import { TextForm } from './TextForm.js';

/**
 * Generator of hashes: of each common algorithm tag and of other tags in the
 * tag syntax, empty and of 32 bytes, in hex and base64, with base64 digits
 * that begin like a prefix (`0x`, `0X`, `base64`), and the malformed forms
 * beside them.
 */
export class HashGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('hashes',
      'hashes of several tags, empty and of 32 bytes, with base64 digits '
      + 'that begin `0x`, `0X`, or `base64`');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];
    const bytes  = Uint8Array.from({ length: 32 }, (_unused, i) => i * 7);

    for (const tag of [
      'fid1', 'sha256', 'md5', 'x', 'com.example.digest@2', 'my_hash', '_'
    ]) {
      result.push(this._prot_item('hash', `#base64[${tag}:]`));
      result.push(this._prot_item('hash',
        `#base64[${tag}:${TextForm.base64(bytes)}]`));
      result.push(this._prot_item('hash',
        `#0x[${tag}: ${TextForm.hex(bytes)}]`));
    }

    for (const prefix of ['0x', '0X', 'base64']) {
      // 43 digits are 32 bytes; the last digit carries 4 bits.
      const digits = `${prefix}${'Ab3_'.repeat(11)}`.slice(0, 42) + 'A';
      result.push(this._prot_item('hash', `#base64[fid1:${digits}]`));
      result.push(this._prot_item('hash', `#base64[sha256:${prefix}AA]`));
    }

    for (const text of [
      '#base64[ fid1 : AQID ]', '#base64[abcd:AQ]', '#0x[sha256:]'
    ]) {
      result.push(this._prot_item('hash', text));
    }

    for (const text of [
      '#base64["abc def": AA]', '#0x[fid1 0102]', '#base64[1abc:AA]',
      '#base64[fid1:A]', '#base64[:AA]', '#base64[fid1:AA:BB]'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const tag    = random.pick(
      ['fid1', 'sha256', 'blake3', 'org.x.h@3', 'my_hash']);
    const digits = TextForm.base64(random.bytes(random.pick([0, 16, 32, 64])));

    return this._prot_item('hash', `#base64[${tag}:${digits}]`);
  }
}
