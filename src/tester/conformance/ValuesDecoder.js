/**
 * Decoder for the `values` file sections of case files: a sequence of values
 * in the language's syntax, concatenated as bytes. Built over the library
 * (whichever copy the caller has: the built tree for the Node tools, the
 * package imports for the in-process tests), so that this tooling does not
 * import the library itself.
 */

/** The decoder. */
export class ValuesDecoder {
  //
  // Static members
  //

  /**
   * Makes a decoding function over the given library pieces.
   *
   * @param {{ Fval1Parser: object, Utf8: object }} library The library's
   *   `Fval1Parser` and `Utf8` classes.
   * @returns {Function} A function from a `values` section's text to its
   *   bytes (a `Uint8Array`), which throws an `Error` for a text that is not
   *   a sequence of bytes and string values.
   */
  static forLibrary(library) {
    const { Fval1Parser, Utf8 } = library;

    return (text) => {
      const parts = [];

      for (const value of Fval1Parser.parseStream(text)) {
        switch (value.typeName) {
          case 'bytes': {
            parts.push(value.value);
            break;
          }

          case 'string': {
            parts.push(Utf8.encode(value.value));
            break;
          }

          default: {
            throw new Error(`A values section may hold only bytes and strings; got a ${value.typeName}.`);
          }
        }
      }

      const total  = parts.reduce((n, p) => n + p.length, 0);
      const result = new Uint8Array(total);
      let   at     = 0;

      for (const part of parts) {
        result.set(part, at);
        at += part.length;
      }

      return result;
    };
  }

  static {
    Object.freeze(this);
  }
}
