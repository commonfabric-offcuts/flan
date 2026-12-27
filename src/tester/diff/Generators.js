import { ArrayGenerator } from './ArrayGenerator.js';
import { BlobGenerator } from './BlobGenerator.js';
import { CallGenerator } from './CallGenerator.js';
import { CharGenerator } from './CharGenerator.js';
import { CharProgramGenerator } from './CharProgramGenerator.js';
import { ClassGenerator } from './ClassGenerator.js';
import { CollectionGenerator } from './CollectionGenerator.js';
import { ControlGenerator } from './ControlGenerator.js';
import { DocCommentGenerator } from './DocCommentGenerator.js';
import { DocumentGenerator } from './DocumentGenerator.js';
import { FloatGenerator } from './FloatGenerator.js';
import { FunctionGenerator } from './FunctionGenerator.js';
import { GrantOutputGenerator } from './GrantOutputGenerator.js';
import { GuardGenerator } from './GuardGenerator.js';
import { HashGenerator } from './HashGenerator.js';
import { HashingGenerator } from './HashingGenerator.js';
import { IntGenerator } from './IntGenerator.js';
import { MalformedGenerator } from './MalformedGenerator.js';
import { MalformedProgramGenerator } from './MalformedProgramGenerator.js';
import { ModuleGenerator } from './ModuleGenerator.js';
import { NestingGenerator } from './NestingGenerator.js';
import { PickleGenerator } from './PickleGenerator.js';
import { ProjectGenerator } from './ProjectGenerator.js';
import { QuantGenerator } from './QuantGenerator.js';
import { RecordGenerator } from './RecordGenerator.js';
import { ScalarGenerator } from './ScalarGenerator.js';
import { StringGenerator } from './StringGenerator.js';
import { TextGenerator } from './TextGenerator.js';

/** @typedef {import('./BaseGenerator.js').BaseGenerator} BaseGenerator */

/**
 * The diff tool's generators of corpus items, by name. A new generator is a
 * subclass of `BaseGenerator` added to {@link Generators.VALUES}, for one of
 * values' texts, or {@link Generators.PROGRAMS}, for one of Flan programs.
 */
export class Generators {
  //
  // Static members
  //

  /** @type {ReadonlyArray<BaseGenerator>} The generators of values' texts. */
  static VALUES = Object.freeze([
    new ScalarGenerator(),
    new IntGenerator(),
    new FloatGenerator(),
    new CharGenerator(),
    new StringGenerator(),
    new BlobGenerator(),
    new HashGenerator(),
    new QuantGenerator(),
    new ArrayGenerator(),
    new RecordGenerator(),
    new PickleGenerator(),
    new NestingGenerator(),
    new DocumentGenerator(),
    new MalformedGenerator()
  ]);

  /** @type {ReadonlyArray<BaseGenerator>} The generators of programs. */
  static PROGRAMS = Object.freeze([
    new CallGenerator(),
    new FunctionGenerator(),
    new ControlGenerator(),
    new CollectionGenerator(),
    new CharProgramGenerator(),
    new TextGenerator(),
    new ClassGenerator(),
    new DocCommentGenerator(),
    new GuardGenerator(),
    new GrantOutputGenerator(),
    new HashingGenerator(),
    new ProjectGenerator(),
    new ModuleGenerator(),
    new MalformedProgramGenerator()
  ]);

  /** @type {ReadonlyArray<BaseGenerator>} Every generator, in order. */
  static ALL =
    Object.freeze([...Generators.VALUES, ...Generators.PROGRAMS]);

  /**
   * Gets the generators whose items a tool can be compared over: for `fvi`,
   * those of values' texts, and for `flan`, all of them.
   *
   * @param {string} tool The tool, `fvi` or `flan`.
   * @returns {ReadonlyArray<BaseGenerator>} The generators.
   */
  static forTool(tool) {
    return (tool === 'flan') ? Generators.ALL : Generators.VALUES;
  }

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
