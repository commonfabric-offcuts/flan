import { BaseFabricValue, FabricInteger, FabricRecord, FabricString, Hole } from '@this/data-model';
import { FabrivalArgumentError, FabrivalInternalError } from '@this/error';
import { Base64Url, IdentifierUtil } from '@this/util';


/**
 * Converter from `FabricValue`s to their text forms, per the language
 * manual: compact single-line form and simple indented form.
 */
export class Stringifier {
  //
  // Static members
  //

  /** @type {string} Format name: compact single-line form. */
  static COMPACT = 'compact';

  /** @type {string} Format name: simple indented form. */
  static SIMPLE_INDENTED = 'simple-indented';

  /** @type {ReadonlyArray<string>} All the format names. */
  static FORMATS =
    Object.freeze([Stringifier.COMPACT, Stringifier.SIMPLE_INDENTED]);

  /** @type {string} One level of indentation. */
  static #INDENT = '  ';

  /**
   * Converts a value to text in the given format.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} [format] The format name, one of {@link #FORMATS}.
   *   Default {@link #SIMPLE_INDENTED}.
   * @returns {string} The text, with no trailing newline.
   */
  static stringify(value, format = Stringifier.SIMPLE_INDENTED) {
    BaseFabricValue.mustBeValue(value);

    switch (format) {
      case Stringifier.COMPACT:         return Stringifier.#compact(value);
      case Stringifier.SIMPLE_INDENTED: return Stringifier.#indented(value, 0);
    }

    throw FabrivalArgumentError.unknownFormat(format);
  }

  /**
   * Converts a value to text in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The text.
   */
  static #compact(value) {
    switch (value.typeName) {
      case 'array': {
        const items = Stringifier.#elementsOf(value).map((e) => (
          (e.holes === undefined)
            ? Stringifier.#compact(e.value)
            : Stringifier.#holeText(e.holes, false)
        ));
        return `[${items.join(',')}]`;
      }
      case 'bytes': {
        return `(:0x${Stringifier.#hexOf(value.value)}:)`;
      }
      case 'hash': {
        return `(#${Stringifier.#tagText(value.tag, false)}:${Base64Url.encode(value.bytes.value)}#)`;
      }
      case 'instance': {
        return `(:${Stringifier.#tagText(value.tag, true)}:${Stringifier.#compact(value.payload)}:)`;
      }
      case 'record': {
        const props = [...value.entries()].map(([k, v]) => (
          `${Stringifier.#keyText(k)}:${Stringifier.#compact(v)}`
        ));
        return `{${props.join(',')}}`;
      }
      default: {
        const payload = Stringifier.#primitivePayloadOf(value);
        return (payload === null)
          ? Stringifier.#atom(value)
          : `(=${value.typeName}:${Stringifier.#compact(payload)}=)`;
      }
    }
  }

  /**
   * Converts a value to text in simple indented form, at the given nesting
   * level. The first line of the result carries no indentation (the caller
   * places it); subsequent lines are indented relative to `level`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} level The nesting level.
   * @returns {string} The text.
   */
  static #indented(value, level) {
    const indent    = Stringifier.#INDENT.repeat(level);
    const indentIn  = Stringifier.#INDENT.repeat(level + 1);
    const multiline = (items, open, close) => (
      (items.length === 0)
        ? `${open}${close}`
        : `${open}\n${items.map((s) => `${indentIn}${s}`).join(',\n')}\n${indent}${close}`
    );

    switch (value.typeName) {
      case 'array': {
        const items = Stringifier.#elementsOf(value).map((e) => (
          (e.holes === undefined)
            ? Stringifier.#indented(e.value, level + 1)
            : Stringifier.#holeText(e.holes, true)
        ));
        return multiline(items, '[', ']');
      }
      case 'bytes': {
        const bytes = value.value;
        if (bytes.length === 0) {
          return '(:0x:)';
        }
        const lines = [];
        for (let i = 0; i < bytes.length; i += 16) {
          const groups = [];
          for (let j = i; (j < i + 16) && (j < bytes.length); j += 4) {
            const group = bytes.subarray(j, Math.min(j + 4, bytes.length));
            groups.push(Stringifier.#hexOf(group));
          }
          lines.push(`${indentIn}${groups.join(' ')}`);
        }
        return `(: 0x\n${lines.join('\n')}\n${indent}:)`;
      }
      case 'hash': {
        return `(# ${Stringifier.#tagText(value.tag, false)}: ${Base64Url.encode(value.bytes.value)} #)`;
      }
      case 'instance': {
        const tag     = Stringifier.#tagText(value.tag, true);
        const payload = Stringifier.#indented(value.payload, level + 1);
        return `(:\n${indentIn}${tag}: ${payload}\n${indent}:)`;
      }
      case 'record': {
        const items = [...value.entries()].map(([k, v]) => (
          `${Stringifier.#keyText(k)}: ${Stringifier.#indented(v, level + 1)}`
        ));
        return multiline(items, '{', '}');
      }
      default: {
        const payload = Stringifier.#primitivePayloadOf(value);

        if (payload === null) {
          return Stringifier.#atom(value);
        } else if (payload.typeName === 'record') {
          // Instance-style: the payload record spreads across lines.
          return `(=\n${indentIn}${value.typeName}: ${Stringifier.#indented(payload, level + 1)}\n${indent}=)`;
        } else {
          return `(= ${value.typeName}: ${Stringifier.#indented(payload, level)} =)`;
        }
      }
    }
  }

  /**
   * Converts an unstructured (or barely structured) value to text, which is
   * the same in both formats.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The text.
   */
  static #atom(value) {
    switch (value.typeName) {
      case 'boolean':   return value.value ? 'true' : 'false';
      case 'float':     return Stringifier.#floatText(value.value);
      case 'integer':   return value.value.toString();
      case 'null':      return 'null';
      case 'string':    return Stringifier.#stringText(value.value);
      case 'symbol':    return `@${Stringifier.#tagText(value.string, false)}`;
      case 'undefined': return 'undefined';
    }

    throw FabrivalInternalError.unexpectedTypeName(value.typeName);
  }

  /**
   * Gets the elements of an array for output, with each run of adjacent holes
   * collapsed into one item.
   *
   * @param {BaseFabricValue} array The array value.
   * @returns {Array<{ value: BaseFabricValue }|{ holes: number }>} The items,
   *   in order: a value, or a count of adjacent holes.
   */
  static #elementsOf(array) {
    const elements = array.elements;
    const result   = [];

    for (let i = 0; i < elements.length; i++) {
      if (elements[i] === Hole.INSTANCE) {
        let holes = 1;
        while ((i + 1 < elements.length)
            && (elements[i + 1] === Hole.INSTANCE)) {
          holes++;
          i++;
        }
        result.push({ holes });
      } else {
        result.push({ value: elements[i] });
      }
    }

    return result;
  }

  /**
   * Converts a float to text, per the manual's `float` page: ECMAScript
   * `Number::toString`, plus a trailing `.` when the result would otherwise
   * look like an integer, and `infinity` / `-infinity` / `nan`.
   *
   * @param {number} value The float.
   * @returns {string} The text.
   */
  static #floatText(value) {
    if (Number.isNaN(value)) {
      return 'nan';
    } else if (value === Infinity) {
      return 'infinity';
    } else if (value === -Infinity) {
      return '-infinity';
    } else if (Object.is(value, -0)) {
      return '-0.';
    }

    const text = String(value);

    return /[.e]/.test(text) ? text : `${text}.`;
  }

  /**
   * Converts bytes to lower case hex.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The hex.
   */
  static #hexOf(bytes) {
    const parts = [];

    for (const b of bytes) {
      parts.push(b.toString(16).padStart(2, '0'));
    }

    return parts.join('');
  }

  /**
   * Converts a run of holes to text: `void` for one, `void * <N>` (indented)
   * or `void*<N>` (compact) for more.
   *
   * @param {number} holes The count.
   * @param {boolean} spaced Whether to space around the `*`.
   * @returns {string} The text.
   */
  static #holeText(holes, spaced) {
    if (holes === 1) {
      return 'void';
    }

    return spaced ? `void * ${holes}` : `void*${holes}`;
  }

  /**
   * Converts a record key to its output text: unquoted if it is an identifier
   * or a minimal whole number, quoted otherwise.
   *
   * @param {string} key The key.
   * @returns {string} The text.
   */
  static #keyText(key) {
    return (IdentifierUtil.isIdentifier(key) || /^(?:0|[1-9][0-9]*)$/.test(key))
      ? key
      : Stringifier.#stringText(key);
  }

  /**
   * Gets the primitive-form payload of a value whose type has no direct syntax
   * (the temporal types, `keyPair`, `regExp`, `unavailable`), or `null` for a
   * value whose type has one and so never prints in primitive form.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {?BaseFabricValue} The payload, or `null`.
   */
  static #primitivePayloadOf(value) {
    switch (value.typeName) {
      case 'epochNsec':
      case 'epochDay':
      case 'durationNsec':
      case 'durationDay': {
        return FabricInteger.from(value.value);
      }
      case 'keyPair': {
        return new FabricRecord([
          ['algorithm', new FabricString(value.algorithm)],
          ['publicKey', value.publicKey],
          ['privateKey', value.privateKey]
        ]);
      }
      case 'regExp': {
        return new FabricRecord([
          ['source', new FabricString(value.source)],
          ['flags', new FabricString(value.flags)],
          ['flavor', new FabricString(value.flavor)]
        ]);
      }
      case 'unavailable': {
        const entries = [['reason', new FabricString(value.reason)]];
        if (value.errorKind !== null) {
          entries.push(['errorKind', new FabricString(value.errorKind)]);
        }
        if (value.errorMessage !== null) {
          entries.push(['errorMessage', new FabricString(value.errorMessage)]);
        }
        return new FabricRecord(entries);
      }
      default: {
        return null;
      }
    }
  }

  /**
   * Converts a string to its quoted-and-escaped output text.
   *
   * @param {string} string The string.
   * @returns {string} The text.
   */
  static #stringText(string) {
    const parts = ['"'];

    for (const ch of string) {
      const cp = ch.codePointAt(0);

      switch (ch) {
        case '"':  parts.push('\\"');  continue;
        case '\\': parts.push('\\\\'); continue;
        case '\n': parts.push('\\n');  continue;
        case '\r': parts.push('\\r');  continue;
        case '\t': parts.push('\\t');  continue;
      }

      if ((cp < 0x20) || (cp === 0x7f) || ((cp >= 0xd800) && (cp <= 0xdfff))) {
        parts.push(`\\u{${cp.toString(16)}}`);
      } else {
        parts.push(ch);
      }
    }

    parts.push('"');
    return parts.join('');
  }

  /**
   * Converts a tag (instance type tag, hash algorithm tag, or symbol string)
   * to its output text: unquoted if it fits the unquoted syntax, quoted
   * otherwise.
   *
   * @param {string} tag The tag.
   * @param {boolean} allowVersion Whether an `@<version>` suffix is part of
   *   the unquoted syntax.
   * @returns {string} The text.
   */
  static #tagText(tag, allowVersion) {
    const match = allowVersion
      ? /^([^@]*)(?:@(0|[1-9][0-9]*))?$/.exec(tag)
      : [tag, tag];

    if (match && IdentifierUtil.isIdentifier(match[1])) {
      return tag;
    }

    return Stringifier.#stringText(tag);
  }

  static {
    Object.freeze(this);
  }
}
