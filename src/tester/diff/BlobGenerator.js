import { BaseGenerator } from './BaseGenerator.js';
import { TextForm } from './TextForm.js';

/**
 * Generator of `blob`s: of 0, 1, 32, 33, and many bytes, in hex and in
 * base64, with whitespace among the digits, with base64 digits that begin
 * like a prefix (`0x`, `0X`, `base64`), and the malformed forms beside them.
 */
export class BlobGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('blobs',
      '`blob`s of 0, 1, 32, 33, and many bytes, in hex and base64, with '
      + 'digits that begin like a prefix');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];
    const bytes  = (n) => Uint8Array.from({ length: n }, (_unused, i) => i);

    for (const n of [0, 1, 2, 3, 32, 33, 64, 65536]) {
      result.push(this._prot_item('blob', `#0x[${TextForm.hex(bytes(n))}]`));
      result.push(this._prot_item('blob',
        `#base64[${TextForm.base64(bytes(n))}]`));
    }

    for (const text of [
      '#0x[00 01 02]', '#0x[aBcD]', '#base64[ AQID ]',
      '#base64[0xAB]', '#base64[0XAB]', '#base64[base64AA]', '#base64[_-8]'
    ]) {
      result.push(this._prot_item('blob', text));
    }

    for (const text of [
      '#0x[0]', '#0X[ABCD]', '#0x[0g]', '#base64[A]', '#base64[AB=]', '#base64[AQ==]',
      '#0x[00', '#0x00]', '#0y[00]', '#[00]', '#base64[+/]'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const bytes = random.bytes(random.pick([0, 1, 31, 32, 33, 100, 1000]));

    return this._prot_item('blob', random.chance(0.5)
      ? `#0x[${TextForm.hex(bytes)}]`
      : `#base64[${TextForm.base64(bytes)}]`);
  }
}
