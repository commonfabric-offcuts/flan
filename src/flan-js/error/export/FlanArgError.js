import { MessageText } from '@this/text-syntax';

import { FlanError } from '#x/FlanError';

/**
 * Error reported when a caller misuses the library's own API: an argument of
 * the wrong type or out of range, or an attempt to construct a value that the
 * API hands out only through a fixed instance. These are host-level errors,
 * about the JavaScript API rather than the formats or Flan; their texts are not
 * part of the specification. Construct instances with the static factories, one
 * per situation.
 */
export class FlanArgError extends FlanError {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static NAME = 'FlanArgError';

  /** @type {ReadonlyArray<string>} Words for small counts, indexed by count. */
  static #COUNT_WORDS = Object.freeze(['zero', 'one', 'two', 'three', 'four']);

  /**
   * A stream which is not positioned where the called method requires.
   *
   * @param {string} what What the stream must be positioned at, e.g.
   *   `` an opening `"` ``.
   * @returns {FlanArgError} The error.
   */
  static streamNotAt(what) {
    return new FlanArgError(`The stream must be positioned at ${what}.`);
  }

  /**
   * A stream mark which has already been used or released.
   *
   * @returns {FlanArgError} The error.
   */
  static markNotLive() {
    return new FlanArgError('The mark has already been used or released.');
  }

  /**
   * A stream mark used while a mark taken after it is still live: marks nest,
   * so each is used before any mark taken before it.
   *
   * @returns {FlanArgError} The error.
   */
  static markOutOfOrder() {
    return new FlanArgError('A mark taken later is still live; marks are used in the reverse of the order they were taken.');
  }

  /**
   * A stream asked for the current token's text, or to rewind to its start,
   * after the token was ended (`endToken()`) and before another started.
   *
   * @returns {FlanArgError} The error.
   */
  static noCurrentToken() {
    return new FlanArgError('No token is current: the last one was ended, and no other has started.');
  }

  /**
   * A request for the location of a position in a stream whose text there
   * has already been let go (it is before the start of the current value).
   *
   * @param {number} position The position.
   * @returns {FlanArgError} The error.
   */
  static positionNotRetained(position) {
    return new FlanArgError(`The text at position ${position} is no longer retained, so it cannot be located.`);
  }

  /**
   * An attempt to instantiate an abstract class directly.
   *
   * @param {string} className The class.
   * @returns {FlanArgError} The error.
   */
  static abstractClass(className) {
    return new FlanArgError(`\`${className}\` is abstract and cannot be instantiated directly.`);
  }

  /**
   * Base64url text with a character outside the alphabet.
   *
   * @param {string} char The character.
   * @returns {FlanArgError} The error.
   */
  static base64urlBadCharacter(char) {
    return new FlanArgError(`Invalid base64url character: \`${MessageText.visibleOf(char)}\`.`);
  }

  /**
   * Base64url text whose length is 1 more than a multiple of 4, which no
   * byte sequence encodes to.
   *
   * @returns {FlanArgError} The error.
   */
  static base64urlBadLength() {
    return new FlanArgError('Invalid base64url length.');
  }

  /**
   * A base64url string with padding that standard base64 would not write.
   *
   * @returns {FlanArgError} The error.
   */
  static base64urlBadPadding() {
    return new FlanArgError('Invalid base64url padding.');
  }

  /**
   * Base64url text whose final character carries non-zero leftover bits.
   *
   * @returns {FlanArgError} The error.
   */
  static base64urlNonCanonical() {
    return new FlanArgError('Non-canonical base64url: leftover bits are not zero.');
  }

  /**
   * A byte copy which would run past the end of its target.
   *
   * @param {number} count How many bytes were to be copied.
   * @param {number} offset Where in the target the copy was to start.
   * @param {number} targetLength The target's length.
   * @returns {FlanArgError} The error.
   */
  static copyOverrunsTarget(count, offset, targetLength) {
    return new FlanArgError(
      `Copy of ${count} byte(s) at offset ${offset} overruns target (length ${targetLength}).`);
  }

  /**
   * A decoder given input after a call that ended its input.
   *
   * @returns {FlanArgError} The error.
   */
  static decoderFinished() {
    return new FlanArgError('The decoder is finished; it takes no more input.');
  }

  /**
   * A digest context used after its digest was taken.
   *
   * @returns {FlanArgError} The error.
   */
  static digestAlreadyTaken() {
    return new FlanArgError('The digest has already been taken.');
  }

  /**
   * An attempt to construct an instance of a class which hands out a fixed
   * set of instances.
   *
   * @param {string} className The class.
   * @param {string} access How to get an instance, e.g. `FabricNull.INSTANCE`.
   * @param {number} count How many instances exist.
   * @returns {FlanArgError} The error.
   */
  static limitedInstances(className, access, count) {
    const countText = FlanArgError.#COUNT_WORDS[count] ?? `${count}`;
    const noun      = (count === 1) ? 'instance' : 'instances';

    return new FlanArgError(`Use \`${access}\`; \`${className}\` has exactly ${countText} ${noun}.`);
  }

  /**
   * An argument which is not of the one type it must be.
   *
   * @param {string} argName The argument.
   * @param {string} typeName The required type, as a JS or library type name.
   * @returns {FlanArgError} The error.
   */
  static mustBe(argName, typeName) {
    return new FlanArgError(`\`${argName}\` must be of type \`${typeName}\`.`);
  }

  /**
   * An array argument which must have no holes but has some.
   *
   * @param {string} argName The argument.
   * @returns {FlanArgError} The error.
   */
  static mustHaveNoHoles(argName) {
    return new FlanArgError(`\`${argName}\` must have no holes.`);
  }

  /**
   * A required argument which was not passed (or was passed as `undefined`).
   *
   * @param {string} argName The argument.
   * @param {string} reason Why it is required, as a clause to follow the
   *   colon, e.g. "a vat needs an import resolution".
   * @returns {FlanArgError} The error.
   */
  static missing(argName, reason) {
    return new FlanArgError(`Missing \`${argName}\`: ${reason}.`);
  }

  /**
   * An argument which must be non-empty but is empty.
   *
   * @param {string} argName The argument.
   * @returns {FlanArgError} The error.
   */
  static mustBeNonEmpty(argName) {
    return new FlanArgError(`\`${argName}\` must be non-empty.`);
  }

  /**
   * An argument above its maximum.
   *
   * @param {string} argName The argument.
   * @param {number} max The maximum allowed.
   * @param {*} actual What was passed.
   * @returns {FlanArgError} The error.
   */
  static mustBeAtMost(argName, max, actual) {
    return new FlanArgError(`\`${argName}\` must be at most ${max}; got ${FlanArgError.#describe(actual)}.`);
  }

  /**
   * An argument which must be a non-negative integer but is not.
   *
   * @param {string} argName The argument.
   * @param {*} actual What was passed.
   * @returns {FlanArgError} The error.
   */
  static mustBeNonNegativeInteger(argName, actual) {
    return new FlanArgError(
      `\`${argName}\` must be a non-negative integer; got \`${FlanArgError.#describe(actual)}\`.`);
  }

  /**
   * An argument which is of none of the types it may be.
   *
   * @param {string} argName The argument.
   * @param {ReadonlyArray<string>} typeNames The allowed types, as JS or
   *   library type names.
   * @returns {FlanArgError} The error.
   */
  static mustBeOneOf(argName, typeNames) {
    const quoted = typeNames.map((t) => `\`${t}\``);
    const list   = (quoted.length <= 2)
      ? quoted.join(' or ')
      : `${quoted.slice(0, -1).join(', ')}, or ${quoted.at(-1)}`;

    return new FlanArgError(`\`${argName}\` must be of type ${list}.`);
  }

  /**
   * A part of a Flan value which is an instance of none of the classes it
   * may be, named as a message names a value of a class (`a \`Record\``).
   *
   * @param {string} argName The part.
   * @param {ReadonlyArray<string>} classNames The names of the classes it
   *   may be of, joined by `or`.
   * @returns {FlanArgError} The error.
   */
  static mustBeOfClasses(argName, classNames) {
    const list = classNames
      .map((c) => `${/^[AEIOU]/.test(c) ? 'an' : 'a'} \`${c}\``)
      .join(' or ');

    return new FlanArgError(`\`${argName}\` must be ${list}.`);
  }

  /**
   * A name which names none of the things of some kind.
   *
   * @param {string} what The kind, e.g. "system Flan program".
   * @param {string} name The name.
   * @returns {FlanArgError} The error.
   */
  static noSuch(what, name) {
    return new FlanArgError(`No such ${what}: \`${name}\`.`);
  }

  /**
   * Something which had to be a `FabricValue` but is not.
   *
   * @param {*} actual What was passed.
   * @returns {FlanArgError} The error.
   */
  static notFabricValue(actual) {
    return new FlanArgError(
      `Expected a \`FabricValue\`; got \`${FlanArgError.#describe(actual)}\`.`);
  }

  /**
   * A use of something which needs `Flan.init()` to have settled first,
   * before it has, such as hashing with `Sha256` on a host where its
   * implementation is loaded on demand.
   *
   * @param {string} what The thing used, e.g. `Sha256`.
   * @returns {FlanArgError} The error.
   */
  static notInitialized(what) {
    return new FlanArgError(
      `\`${what}\` is not initialized; await \`Flan.init()\` first.`);
  }

  /**
   * A slice which does not fit within the thing being sliced.
   *
   * @param {number} start Inclusive start of the slice.
   * @param {number} end Exclusive end of the slice.
   * @param {number} length Length of the thing being sliced.
   * @returns {FlanArgError} The error.
   */
  static sliceOutOfRange(start, end, length) {
    return new FlanArgError(`Slice [${start}, ${end}) out of range (length ${length}).`);
  }

  /**
   * A malformed `--read-format` or `--write-format` option value, with the
   * message to report as given (the CLI's option parser composes it).
   *
   * @param {string} message The message.
   * @returns {FlanArgError} The error.
   */
  static badFormatOption(message) {
    return new FlanArgError(message);
  }

  /**
   * An output format name which is not one of the defined formats.
   *
   * @param {*} format The name as given.
   * @returns {FlanArgError} The error.
   */
  static unknownFormat(format) {
    return new FlanArgError(`Unknown format: \`${FlanArgError.#describe(format)}\`.`);
  }

  /**
   * A type name which names no `FabricValue` type.
   *
   * @param {*} typeName The name as given.
   * @returns {FlanArgError} The error.
   */
  static unknownTypeName(typeName) {
    return new FlanArgError(`No such type: \`${FlanArgError.#describe(typeName)}\`.`);
  }

  /**
   * An argument lacking a required property, or having it with the wrong
   * type.
   *
   * @param {string} argName The argument name.
   * @param {string} propertyName The property name.
   * @param {string} typeName The required type.
   * @returns {FlanArgError} The error.
   */
  static mustHaveProperty(argName, propertyName, typeName) {
    return new FlanArgError(`\`${argName}\` must have a \`${propertyName}\` of type \`${typeName}\`.`);
  }

  /**
   * An option whose value is not one of the values it takes.
   *
   * @param {string} optionName The option name.
   * @param {ReadonlyArray<string>} values The values it takes.
   * @param {*} actual The value given.
   * @returns {FlanArgError} The error.
   */
  static mustBeOptionValue(optionName, values, actual) {
    const quoted = values.map((v) => `\`${v}\``).join(' or ');

    return new FlanArgError(`Option \`${optionName}\` must be ${quoted}; got \`${FlanArgError.#describe(actual)}\`.`);
  }

  /**
   * A name looked up in an environment which does not bind it.
   *
   * @param {string} name The name.
   * @returns {FlanArgError} The error.
   */
  static unboundName(name) {
    return new FlanArgError(`No binding for the name \`${name}\`.`);
  }

  /**
   * An options object with a key the callee does not define.
   *
   * @param {string} argName The argument name.
   * @param {string} key The unrecognized key.
   * @returns {FlanArgError} The error.
   */
  static unknownOption(argName, key) {
    return new FlanArgError(`\`${argName}\` has unrecognized option \`${MessageText.contentOf(key)}\`.`);
  }

  /**
   * A palette option record mixing a color-mode key (`light` or `dark`) with
   * other keys.
   *
   * @param {string} key The stray key.
   * @returns {FlanArgError} The error.
   */
  static mixedPaletteRecord(key) {
    return new FlanArgError(`A per-mode palette record may only have the keys \`light\` and \`dark\`; got \`${MessageText.contentOf(key)}\`.`);
  }

  /**
   * A problem within one mode's palette of a per-mode palette record.
   *
   * @param {string} mode The mode key, `light` or `dark`.
   * @param {Error} cause The problem.
   * @returns {FlanArgError} The error.
   */
  static inPaletteMode(mode, cause) {
    return new FlanArgError(`In \`${mode}\`: ${cause.message}`, { cause });
  }

  /**
   * A hash algorithm registration under a name already registered to a
   * different class.
   *
   * @param {string} name The algorithm name.
   * @returns {FlanArgError} The error.
   */
  static hashAlgorithmTaken(name) {
    return new FlanArgError(`Hash algorithm \`${name}\` is already registered to a different class.`);
  }

  /**
   * A color specification which is not one.
   *
   * @param {string} reason What is wrong with it.
   * @returns {FlanArgError} The error.
   */
  static invalidColor(reason) {
    return new FlanArgError(`Invalid color: ${reason}.`);
  }

  /**
   * A renderer of unlimited width whose palette has a `border` entry: a
   * border is drawn at the output width.
   *
   * @returns {FlanArgError} The error.
   */
  static borderNeedsWidth() {
    return new FlanArgError('A palette with a `border` entry needs a limited width.');
  }

  /**
   * A span of a kind other than whitespace whose text holds a newline.
   *
   * @param {string} kindName The kind's name.
   * @returns {FlanArgError} The error.
   */
  static newlineInSpan(kindName) {
    return new FlanArgError(`A span of kind \`${kindName}\` cannot hold a newline.`);
  }

  /**
   * A whitespace span holding a newline along with other text.
   *
   * @returns {FlanArgError} The error.
   */
  static newlineNotAlone() {
    return new FlanArgError('A newline must be a whitespace span of its own.');
  }

  /**
   * A color name which is not one of the sixteen standard ones.
   *
   * @param {*} name The name.
   * @returns {FlanArgError} The error.
   */
  static unknownColorName(name) {
    return new FlanArgError(`Unknown color name: \`${MessageText.contentOf(String(name))}\`.`);
  }

  /**
   * A span kind name which is not one of the defined kinds.
   *
   * @param {*} name The name.
   * @returns {FlanArgError} The error.
   */
  static unknownSpanKind(name) {
    return new FlanArgError(`Unknown span kind: \`${MessageText.contentOf(String(name))}\`.`);
  }

  /**
   * Describes an arbitrary JS value for a message, without ever throwing (as
   * `String()` can for some objects) and without consulting the library's
   * own stringification, which is for `FabricValue`s only.
   *
   * @param {*} value The value.
   * @returns {string} A short description: the text of a primitive, or the
   *   class name of an object.
   */
  static #describe(value) {
    switch (typeof value) {
      case 'string': {
        return value;
      }

      case 'bigint': {
        return `${value}n`;
      }

      case 'symbol': {
        return value.description ?? 'symbol';
      }

      case 'function': {
        return value.name ? `function ${value.name}` : 'function';
      }

      case 'object': {
        if (value === null) {
          return 'null';
        }
        return value.constructor?.name ?? 'object';
      }

      default: {
        return `${value}`;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
