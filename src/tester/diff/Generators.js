import { ArrayGenerator } from './ArrayGenerator.js';
import { BlobGenerator } from './BlobGenerator.js';
import { DocumentGenerator } from './DocumentGenerator.js';
import { FloatGenerator } from './FloatGenerator.js';
import { HashGenerator } from './HashGenerator.js';
import { InstanceGenerator } from './InstanceGenerator.js';
import { IntGenerator } from './IntGenerator.js';
import { MalformedGenerator } from './MalformedGenerator.js';
import { NestingGenerator } from './NestingGenerator.js';
import { QuantGenerator } from './QuantGenerator.js';
import { RecordGenerator } from './RecordGenerator.js';
import { ScalarGenerator } from './ScalarGenerator.js';
import { StringGenerator } from './StringGenerator.js';

/** @typedef {import('./BaseGenerator.js').BaseGenerator} BaseGenerator */

/**
 * The diff tool's generators of corpus items, by name. A new generator is a
 * subclass of `BaseGenerator` added to {@link Generators.ALL}.
 */
export class Generators {
  //
  // Static members
  //

  /** @type {ReadonlyArray<BaseGenerator>} Every generator, in order. */
  static ALL = Object.freeze([
    new ScalarGenerator(),
    new IntGenerator(),
    new FloatGenerator(),
    new StringGenerator(),
    new BlobGenerator(),
    new HashGenerator(),
    new QuantGenerator(),
    new ArrayGenerator(),
    new RecordGenerator(),
    new InstanceGenerator(),
    new NestingGenerator(),
    new DocumentGenerator(),
    new MalformedGenerator()
  ]);

  /**
   * Gets a generator by name.
   *
   * @param {string} name The name.
   * @returns {BaseGenerator} The generator.
   * @throws {Error} Thrown if there is none by that name.
   */
  static named(name) {
    const result = Generators.ALL.find((g) => g.name === name);

    if (result === undefined) {
      throw new Error(`No generator named: ${name}`);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
