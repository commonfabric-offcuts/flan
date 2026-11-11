import { FabrivalError } from '#x/FabrivalError';

/**
 * Error reported when a caller misuses the library's own API: an argument of
 * the wrong type or out of range, or an attempt to construct a value that the
 * API hands out only through a fixed instance. These are host-level errors,
 * about the JavaScript API rather than the formats or Flan; their texts are not
 * part of the specification. Construct instances with the static factories, one
 * per situation.
 */
export class FabrivalArgumentError extends FabrivalError {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static NAME = 'FabrivalArgumentError';

  /**
   * A stream which is not positioned where the called method requires.
   *
   * @param {string} what What the stream must be positioned at, e.g.
   *   `` an opening `"` ``.
   * @returns {FabrivalArgumentError} The error.
   */
  static streamNotAt(what) {
    return new FabrivalArgumentError(`The stream must be positioned at ${what}.`);
  }

  /**
   * A stream mark which has already been used or released.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static markNotLive() {
    return new FabrivalArgumentError('The mark has already been used or released.');
  }

  /**
   * A stream mark used while a mark taken after it is still live: marks nest,
   * so each is used before any mark taken before it.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static markOutOfOrder() {
    return new FabrivalArgumentError('A mark taken later is still live; marks are used in the reverse of the order they were taken.');
  }

  /**
   * A request for the location of a position in a stream whose text there
   * has already been let go (it is before the start of the current value).
   *
   * @param {number} position The position.
   * @returns {FabrivalArgumentError} The error.
   */
  static positionNotRetained(position) {
    return new FabrivalArgumentError(`The text at position ${position} is no longer retained, so it cannot be located.`);
  }

  /**
   * An attempt to instantiate an abstract class directly.
   *
   * @param {string} className The class.
   * @returns {FabrivalArgumentError} The error.
   */
  static abstractClass(className) {
    return new FabrivalArgumentError(`\`${className}\` is abstract and cannot be instantiated directly.`);
  }

  /**
   * Base64url text with a character outside the alphabet.
   *
   * @param {string} char The character.
   * @returns {FabrivalArgumentError} The error.
   */
  static base64urlBadCharacter(char) {
    return new FabrivalArgumentError(`Invalid base64url character: \`${char}\`.`);
  }

  /**
   * Base64url text whose length is 1 more than a multiple of 4, which no
   * byte sequence encodes to.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static base64urlBadLength() {
    return new FabrivalArgumentError('Invalid base64url length.');
  }

  /**
   * A base64url string with padding that standard base64 would not write.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static base64urlBadPadding() {
    return new FabrivalArgumentError('Invalid base64url padding.');
  }

  /**
   * Base64url text whose final character carries non-zero leftover bits.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static base64urlNonCanonical() {
    return new FabrivalArgumentError('Non-canonical base64url: leftover bits are not zero.');
  }

  /**
   * A byte copy which would run past the end of its target.
   *
   * @param {number} count How many bytes were to be copied.
   * @param {number} offset Where in the target the copy was to start.
   * @param {number} targetLength The target's length.
   * @returns {FabrivalArgumentError} The error.
   */
  static copyOverrunsTarget(count, offset, targetLength) {
    return new FabrivalArgumentError(
      `Copy of ${count} byte(s) at offset ${offset} overruns target (length ${targetLength}).`);
  }

  /**
   * A decoder given input after being told the input had ended.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static decoderFinished() {
    return new FabrivalArgumentError('The decoder is finished; it takes no more input.');
  }

  /**
   * A digest context used after its digest was taken.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static digestAlreadyTaken() {
    return new FabrivalArgumentError('The digest has already been taken.');
  }

  /**
   * An attempt to construct an instance of a class which hands out a fixed
   * set of instances.
   *
   * @param {string} className The class.
   * @param {string} access How to get an instance, e.g. `FabricNull.INSTANCE`.
   * @param {number} count How many instances exist.
   * @returns {FabrivalArgumentError} The error.
   */
  static limitedInstances(className, access, count) {
    const countText = FabrivalArgumentError.#COUNT_WORDS[count] ?? `${count}`;
    const noun      = (count === 1) ? 'instance' : 'instances';

    return new FabrivalArgumentError(`Use \`${access}\`; \`${className}\` has exactly ${countText} ${noun}.`);
  }

  /**
   * An argument which is not of the one type it must be.
   *
   * @param {string} argumentName The argument.
   * @param {string} typeName The required type, as a JS or library type name.
   * @returns {FabrivalArgumentError} The error.
   */
  static mustBe(argumentName, typeName) {
    return new FabrivalArgumentError(`\`${argumentName}\` must be of type \`${typeName}\`.`);
  }

  /**
   * An argument which must be non-empty but is empty.
   *
   * @param {string} argumentName The argument.
   * @returns {FabrivalArgumentError} The error.
   */
  static mustBeNonEmpty(argumentName) {
    return new FabrivalArgumentError(`\`${argumentName}\` must be non-empty.`);
  }

  /**
   * An argument above its maximum.
   *
   * @param {string} argumentName The argument.
   * @param {number} max The maximum allowed.
   * @param {*} actual What was passed.
   * @returns {FabrivalArgumentError} The error.
   */
  static mustBeAtMost(argumentName, max, actual) {
    return new FabrivalArgumentError(`\`${argumentName}\` must be at most ${max}; got ${FabrivalArgumentError.#describe(actual)}.`);
  }

  /**
   * A value that would nest deeper than this implementation's values can:
   * the elements or payload given to a container's constructor.
   *
   * @param {number} max The most levels a value can nest.
   * @returns {FabrivalArgumentError} The error.
   */
  static nestingTooDeep(max) {
    return new FabrivalArgumentError(`Nesting too deep: more than ${max} levels.`);
  }

  /**
   * An argument which must be a non-negative integer but is not.
   *
   * @param {string} argumentName The argument.
   * @param {*} actual What was passed.
   * @returns {FabrivalArgumentError} The error.
   */
  static mustBeNonNegativeInteger(argumentName, actual) {
    return new FabrivalArgumentError(
      `\`${argumentName}\` must be a non-negative integer; got \`${FabrivalArgumentError.#describe(actual)}\`.`);
  }

  /**
   * An argument which is of none of the types it may be.
   *
   * @param {string} argumentName The argument.
   * @param {ReadonlyArray<string>} typeNames The allowed types, as JS or
   *   library type names.
   * @returns {FabrivalArgumentError} The error.
   */
  static mustBeOneOf(argumentName, typeNames) {
    const quoted = typeNames.map((t) => `\`${t}\``);
    const list   = (quoted.length <= 2)
      ? quoted.join(' or ')
      : `${quoted.slice(0, -1).join(', ')}, or ${quoted.at(-1)}`;

    return new FabrivalArgumentError(`\`${argumentName}\` must be of type ${list}.`);
  }

  /**
   * Something which had to be a `FabricValue` but is not.
   *
   * @param {*} actual What was passed.
   * @returns {FabrivalArgumentError} The error.
   */
  static notFabricValue(actual) {
    return new FabrivalArgumentError(
      `Expected a \`FabricValue\`; got \`${FabrivalArgumentError.#describe(actual)}\`.`);
  }

  /**
   * A use of something which needs `Fabrival.init()` to have settled first,
   * before it has: today, hashing with `Sha256` on a host where its
   * implementation is loaded on demand.
   *
   * @param {string} what The thing used, e.g. `Sha256`.
   * @returns {FabrivalArgumentError} The error.
   */
  static notInitialized(what) {
    return new FabrivalArgumentError(
      `\`${what}\` is not initialized; await \`Fabrival.init()\` first.`);
  }

  /**
   * A slice which does not fit within the thing being sliced.
   *
   * @param {number} start Inclusive start of the slice.
   * @param {number} end Exclusive end of the slice.
   * @param {number} length Length of the thing being sliced.
   * @returns {FabrivalArgumentError} The error.
   */
  static sliceOutOfRange(start, end, length) {
    return new FabrivalArgumentError(`Slice [${start}, ${end}) out of range (length ${length}).`);
  }

  /**
   * An `unavailable` with reason `error` but no error kind.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static unavailableErrorNeedsKind() {
    return new FabrivalArgumentError('Unavailable reason `error` requires an error kind.');
  }

  /**
   * An `unavailable` whose reason does not take an error kind, but was given
   * one.
   *
   * @param {string} reason The reason.
   * @returns {FabrivalArgumentError} The error.
   */
  static unavailableReasonTakesNoKind(reason) {
    return new FabrivalArgumentError(`Unavailable reason \`${reason}\` does not take an error kind.`);
  }

  /**
   * An `unavailable` whose reason does not take an error message, but was
   * given one.
   *
   * @param {string} reason The reason.
   * @returns {FabrivalArgumentError} The error.
   */
  static unavailableReasonTakesNoMessage(reason) {
    return new FabrivalArgumentError(`Unavailable reason \`${reason}\` does not take an error message.`);
  }

  /**
   * An `unavailable` error kind outside the allowed set.
   *
   * @param {string} kind The kind as given.
   * @returns {FabrivalArgumentError} The error.
   */
  static unavailableUnknownErrorKind(kind) {
    return new FabrivalArgumentError(`Unknown unavailable error kind: \`${kind}\`.`);
  }

  /**
   * An `unavailable` reason outside the allowed set.
   *
   * @param {string} reason The reason as given.
   * @returns {FabrivalArgumentError} The error.
   */
  static unavailableUnknownReason(reason) {
    return new FabrivalArgumentError(`Unknown unavailable reason: \`${reason}\`.`);
  }

  /**
   * A malformed `--read-format` or `--write-format` option value, with the
   * message to report as given (the CLI's option parser composes it).
   *
   * @param {string} message The message.
   * @returns {FabrivalArgumentError} The error.
   */
  static badFormatOption(message) {
    return new FabrivalArgumentError(message);
  }

  /**
   * An output format name which is not one of the defined formats.
   *
   * @param {*} format The name as given.
   * @returns {FabrivalArgumentError} The error.
   */
  static unknownFormat(format) {
    return new FabrivalArgumentError(`Unknown format: \`${FabrivalArgumentError.#describe(format)}\`.`);
  }

  /**
   * A hash algorithm name which Flan does not define.
   *
   * @param {string} name The name.
   * @returns {FabrivalArgumentError} The error.
   */
  static unknownHashAlgorithm(name) {
    return new FabrivalArgumentError(`Unknown hash algorithm: \`${name}\`.`);
  }

  /**
   * A type name which names no `FabricValue` type.
   *
   * @param {*} typeName The name as given.
   * @returns {FabrivalArgumentError} The error.
   */
  static unknownTypeName(typeName) {
    return new FabrivalArgumentError(`No such type: \`${FabrivalArgumentError.#describe(typeName)}\`.`);
  }

  /** @type {ReadonlyArray<string>} Words for small counts, indexed by count. */
  static #COUNT_WORDS = Object.freeze(['zero', 'one', 'two', 'three', 'four']);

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

  /**
   * An argument lacking a required property, or having it with the wrong
   * type.
   *
   * @param {string} argumentName The argument name.
   * @param {string} propertyName The property name.
   * @param {string} typeName The required type.
   * @returns {FabrivalArgumentError} The error.
   */
  static mustHaveProperty(argumentName, propertyName, typeName) {
    return new FabrivalArgumentError(`\`${argumentName}\` must have a \`${propertyName}\` of type \`${typeName}\`.`);
  }

  /**
   * An option whose value is not one of the values it takes.
   *
   * @param {string} optionName The option name.
   * @param {ReadonlyArray<string>} values The values it takes.
   * @param {*} actual The value given.
   * @returns {FabrivalArgumentError} The error.
   */
  static mustBeOptionValue(optionName, values, actual) {
    const quoted = values.map((v) => `\`${v}\``).join(' or ');

    return new FabrivalArgumentError(`Option \`${optionName}\` must be ${quoted}; got \`${FabrivalArgumentError.#describe(actual)}\`.`);
  }

  /**
   * An options object with a key the callee does not define.
   *
   * @param {string} argumentName The argument name.
   * @param {string} key The unrecognized key.
   * @returns {FabrivalArgumentError} The error.
   */
  static unknownOption(argumentName, key) {
    return new FabrivalArgumentError(`\`${argumentName}\` has unrecognized option \`${key}\`.`);
  }

  /**
   * A palette option record mixing a color-mode key (`light` or `dark`) with
   * other keys.
   *
   * @param {string} key The stray key.
   * @returns {FabrivalArgumentError} The error.
   */
  static mixedPaletteRecord(key) {
    return new FabrivalArgumentError(`A per-mode palette record may only have the keys \`light\` and \`dark\`; got \`${key}\`.`);
  }

  /**
   * A problem within one mode's palette of a per-mode palette record.
   *
   * @param {string} mode The mode key, `light` or `dark`.
   * @param {Error} cause The problem.
   * @returns {FabrivalArgumentError} The error.
   */
  static inPaletteMode(mode, cause) {
    return new FabrivalArgumentError(`In \`${mode}\`: ${cause.message}`, { cause });
  }

  /**
   * A hash algorithm registration under a name already registered to a
   * different class.
   *
   * @param {string} name The algorithm name.
   * @returns {FabrivalArgumentError} The error.
   */
  static hashAlgorithmTaken(name) {
    return new FabrivalArgumentError(`Hash algorithm \`${name}\` is already registered to a different class.`);
  }

  /**
   * A color specification which is not one.
   *
   * @param {string} reason What is wrong with it.
   * @returns {FabrivalArgumentError} The error.
   */
  static invalidColor(reason) {
    return new FabrivalArgumentError(`Invalid color: ${reason}.`);
  }

  /**
   * A span of a kind other than whitespace whose text holds a newline.
   *
   * @param {string} kindName The kind's name.
   * @returns {FabrivalArgumentError} The error.
   */
  static newlineInSpan(kindName) {
    return new FabrivalArgumentError(`A span of kind \`${kindName}\` cannot hold a newline.`);
  }

  /**
   * A whitespace span holding a newline along with other text.
   *
   * @returns {FabrivalArgumentError} The error.
   */
  static newlineNotAlone() {
    return new FabrivalArgumentError('A newline must be a whitespace span of its own.');
  }

  /**
   * A color depth name which is not one of the defined depths.
   *
   * @param {*} depth The depth.
   * @returns {FabrivalArgumentError} The error.
   */
  static unknownColorDepth(depth) {
    return new FabrivalArgumentError(`Unknown color depth: \`${depth}\`.`);
  }

  /**
   * A color name which is not one of the sixteen standard ones.
   *
   * @param {*} name The name.
   * @returns {FabrivalArgumentError} The error.
   */
  static unknownColorName(name) {
    return new FabrivalArgumentError(`Unknown color name: \`${name}\`.`);
  }

  /**
   * A span kind name which is not one of the defined kinds.
   *
   * @param {*} name The name.
   * @returns {FabrivalArgumentError} The error.
   */
  static unknownSpanKind(name) {
    return new FabrivalArgumentError(`Unknown span kind: \`${name}\`.`);
  }

  static {
    Object.freeze(this);
  }
}
