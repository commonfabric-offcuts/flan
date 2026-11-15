import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of `instance`s: under each of the six standard instance tags
 * with valid and malformed payloads, under tags of other types with each
 * payload form, and the malformed forms beside them.
 */
export class InstanceGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('instances',
      '`instance`s of the six standard tags, with valid and malformed '
      + 'payloads, and of other tags');
    Object.freeze(this);
  }

  /** @override */
  _impl_fixed() {
    const result = [];

    for (const tag of ['EpochNsec', 'EpochDay', 'DurationNsec', 'DurationDay']) {
      for (const payload of [
        '0', '-1', '1700000000000000000', String(2n ** 64n), String(-(2n ** 200n))
      ]) {
        result.push(this._prot_item('instance', `#${tag}@1(${payload})`));
      }

      for (const payload of ['"x"', '1.5', 'null', '[1]', '{a: 1}']) {
        result.push(this._prot_item('any', `#${tag}@1(${payload})`));
      }
    }

    const key = 'privateKey: #0x[9d61], publicKey: #0x[d75a]';

    for (const payload of [
      `{algorithm: "Ed25519", ${key}}`,
      '{algorithm: "RSA-PSS", privateKey: #0x[], publicKey: #0x[]}'
    ]) {
      result.push(this._prot_item('instance', `#KeyPair@1 ${payload}`));
    }

    for (const payload of [
      `{algorithm: "", ${key}}`, `{${key}}`, `{algorithm: 1, ${key}}`,
      `{algorithm: "Ed25519", ${key}, extra: 1}`,
      '{algorithm: "Ed25519", privateKey: "x", publicKey: #0x[]}', '(1)', '[]'
    ]) {
      result.push(this._prot_item('any', `#KeyPair@1 ${payload}`));
    }

    for (const payload of [
      '{reason: "pending"}', '{reason: "syncing"}',
      '{reason: "error", errorKind: "network"}',
      '{reason: "error", errorKind: "decode", errorMessage: "Bad byte."}'
    ]) {
      result.push(this._prot_item('instance', `#Unavailable@1 ${payload}`));
    }

    for (const payload of [
      '{}', '{reason: "later"}', '{reason: "pending", errorKind: "network"}',
      '{reason: "error"}', '{reason: "error", errorKind: "other"}',
      '{reason: "pending", errorMessage: "x"}', '{reason: "pending", x: 1}',
      '("pending")'
    ]) {
      result.push(this._prot_item('any', `#Unavailable@1 ${payload}`));
    }

    for (const text of [
      '#Foo@1(1)', '#Foo@1 [1, 2]', '#Foo@1 {a: 1}', '#Foo@1({})',
      '#com.example.Thing@2 {a: #Bar@1(null)}', '#EpochNsec@2(0)',
      '#Foo@4294967295(0)'
    ]) {
      result.push(this._prot_item('instance', text));
    }

    for (const text of [
      '#Foo(1)', '#Foo@0(1)', '#Foo@1', '#Foo@1 1', '#"Foo@1"(1)',
      '#1Foo@1(1)', '#Foo@1(1, 2)'
    ]) {
      result.push(this._prot_item('error', text));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const tag = random.pick(['EpochNsec', 'EpochDay', 'DurationNsec',
      'DurationDay']);
    const sign = random.pick(['', '-']);

    return this._prot_item('instance',
      `#${tag}@1(${sign}${random.digits(random.inRange(1, 30))})`);
  }
}
