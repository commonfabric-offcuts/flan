/**
 * Comparison of a `| quote` command's output with its expectation: each is
 * read as one string value in the value syntax, and the two are compared by
 * content, as `conformance/README.md` specifies. Built over the library
 * (whichever copy the caller has), like `ValuesDecoder`, so that this tooling
 * does not import the library itself.
 */

/**
 * Gets the message of a thrown value.
 *
 * @param {*} e The thrown value.
 * @returns {string} Its message.
 */
function messageOf(e) {
  return (e instanceof Error) ? e.message : String(e);
}

/** The comparer. */
export class QuotedOutput {
  //
  // Static members
  //

  /**
   * Makes a comparer over the given library pieces.
   *
   * @param {{ ValueParser: object, Utf8: object }} library The library's
   *   `ValueParser` and `Utf8` classes.
   * @returns {{ contentOf: Function, compare: Function }} `contentOf(bytes)`
   *   reads bytes as one string value and returns its content, throwing an
   *   `Error` if they are not exactly that; `compare(expected, actual)` takes
   *   two such byte arrays and returns `{ equal, expected, actual, problem }`,
   *   where `expected` and `actual` are the contents (`actual` is `null` if
   *   the actual bytes do not read as a string, and `problem` then says why),
   *   and an unreadable expectation throws, since that is a case-file error.
   */
  static forLibrary(library) {
    const { ValueParser, Utf8 } = library;

    const contentOf = (bytes) => {
      const text = Utf8.decode(bytes);
      let   value;

      try {
        value = ValueParser.parseOne(text);
      } catch (e) {
        throw new Error(`Not a single value: ${messageOf(e)}`);
      }

      if (value.typeName !== 'string') {
        throw new Error(`Not a string value; got a ${value.typeName}.`);
      }

      return value.value;
    };

    const compare = (expectedBytes, actualBytes) => {
      const expected = contentOf(expectedBytes);
      let   actual   = null;
      let   problem  = null;

      try {
        actual = contentOf(actualBytes);
      } catch (e) {
        problem =
          `stdout does not read as one string value: ${messageOf(e)}`;
      }

      if ((problem === null) && (actual !== expected)) {
        problem = 'stdout differs as a string value';
      }

      return { equal: problem === null, expected, actual, problem };
    };

    return { contentOf, compare };
  }

  static {
    Object.freeze(this);
  }
}
