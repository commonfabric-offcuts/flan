import {
  BaseFabricValue, FabricKeyPair, FabricRegExp, FabricUnavailable
} from '@this/data-model';
import { PrimitivePayloadProblem } from '@this/error';

/**
 * The meaning of a primitive form's payload, `##<type>(<payload>)`, per the
 * manual's datatypes page: which value a payload denotes for a type, or what
 * is wrong with it. It is shared by the two places a payload is checked: the
 * value parser (`BaseValueParser`), for a literal primitive form,
 * which reports a problem as a syntax error; and the `fvi` language's
 * constructions, for a primitive form with parts, whose payload is known
 * only when it is evaluated and which reports a problem as a runtime error.
 * Either way the problem is described the same, as a
 * `PrimitivePayloadProblem` (from `@this/error`).
 */
export class PrimitiveFormUtil {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Converts a primitive form's payload to the value it denotes for a type,
   * or describes what is wrong with it. Which types have the form is the
   * data model's to say (`BaseFabricValue.hasPrimitiveForm()`); the caller
   * has checked it. For a type with a direct syntax, the payload must be a
   * value of that type and is the result; for the primitive-only types, the
   * payload is an integer or a record of the shape the manual gives for that
   * type.
   *
   * @param {string} typeName The primitive type name.
   * @param {BaseFabricValue} payload The payload.
   * @returns {BaseFabricValue|PrimitivePayloadProblem} The value, or the
   *   problem.
   */
  static valueFrom(typeName, payload) {
    switch (typeName) {
      case 'epochNsec':
      case 'epochDay':
      case 'durationNsec':
      case 'durationDay': {
        if (payload.typeName !== 'integer') {
          return PrimitivePayloadProblem.wrongType(
            typeName, 'integer', payload.typeName);
        }
        return new (BaseFabricValue.classForTypeName(typeName))(payload);
      }

      case 'keyPair': {
        const parts = PrimitiveFormUtil.#recordParts(typeName, payload,
          { algorithm: 'string', publicKey: 'bytes', privateKey: 'bytes' }, []);

        if (parts instanceof PrimitivePayloadProblem) {
          return parts;
        } else if (parts.algorithm.value === '') {
          return PrimitivePayloadProblem.emptyProperty(typeName, 'algorithm');
        }

        return new FabricKeyPair(
          parts.algorithm, parts.publicKey, parts.privateKey);
      }

      case 'regExp': {
        const parts = PrimitiveFormUtil.#recordParts(typeName, payload,
          { source: 'string', flags: 'string', flavor: 'string' }, []);

        return (parts instanceof PrimitivePayloadProblem)
          ? parts
          : new FabricRegExp(parts.source, parts.flags, parts.flavor);
      }

      case 'unavailable': {
        return PrimitiveFormUtil.#unavailableFrom(payload);
      }

      default: {
        // A type with a direct syntax: the payload must simply be of that type.
        return (payload.typeName === typeName)
          ? payload
          : PrimitivePayloadProblem.wrongType(
            typeName, typeName, payload.typeName);
      }
    }
  }

  /**
   * Validates a primitive form's record payload against a shape, returning
   * its parts.
   *
   * @param {string} typeName The primitive type name, for problems.
   * @param {BaseFabricValue} payload The payload.
   * @param {object} required Map from required key to the type name its
   *   value must have.
   * @param {Array<string>} optional Optional keys, each of which must be a
   *   string if present.
   * @returns {object|PrimitivePayloadProblem} Map from key to part value, for
   *   the keys present; or the problem.
   */
  static #recordParts(typeName, payload, required, optional) {
    if (payload.typeName !== 'record') {
      return PrimitivePayloadProblem.wrongType(
        typeName, 'record', payload.typeName);
    }

    const result = {};

    for (const [key, value] of payload.entries()) {
      const wantType =
        required[key] ?? (optional.includes(key) ? 'string' : null);

      if (wantType === null) {
        return PrimitivePayloadProblem.extraProperty(typeName, key);
      } else if (value.typeName !== wantType) {
        return PrimitivePayloadProblem.propertyWrongType(
          typeName, key, wantType, value.typeName);
      }

      result[key] = value;
    }

    for (const key of Object.keys(required)) {
      if (!(key in result)) {
        return PrimitivePayloadProblem.missingProperty(typeName, key);
      }
    }

    return result;
  }

  /**
   * Converts an `unavailable` payload to its value, or describes what is
   * wrong with it.
   *
   * @param {BaseFabricValue} payload The payload.
   * @returns {FabricUnavailable|PrimitivePayloadProblem} The value, or the
   *   problem.
   */
  static #unavailableFrom(payload) {
    const parts = PrimitiveFormUtil.#recordParts('unavailable', payload,
      { reason: 'string' }, ['errorKind', 'errorMessage']);

    if (parts instanceof PrimitivePayloadProblem) {
      return parts;
    }

    const reason  = parts.reason.value;
    const kind    = parts.errorKind?.value ?? null;
    const message = parts.errorMessage?.value ?? null;
    const isError = (reason === 'error');

    if (!FabricUnavailable.REASONS.includes(reason)) {
      return PrimitivePayloadProblem.unavailableUnknownReason(reason);
    } else if (isError && (kind === null)) {
      return PrimitivePayloadProblem.unavailableErrorNeedsKind();
    } else if (!isError && (kind !== null)) {
      return PrimitivePayloadProblem.unavailableReasonTakesNoKind(reason);
    } else if (!isError && (message !== null)) {
      return PrimitivePayloadProblem.unavailableReasonTakesNoMessage(reason);
    } else if (isError && !FabricUnavailable.ERROR_KINDS.includes(kind)) {
      return PrimitivePayloadProblem.unavailableUnknownErrorKind(kind);
    }

    return new FabricUnavailable(
      parts.reason, parts.errorKind ?? null, parts.errorMessage ?? null);
  }

  static {
    Object.freeze(this);
  }
}
