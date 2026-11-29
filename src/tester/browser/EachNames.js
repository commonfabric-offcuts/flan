/**
 * The `each` tables and test names of the browser shim (`shim.js`), apart
 * from it so that they can be tested under Node, where the shim's globals
 * cannot be installed.
 */

/**
 * The table handling of the browser shim's `test.each()` and `describe.each()`:
 * turning a table into rows, and a row into a test's name. Based on the
 * behavior of Jest's `jest-each`
 * (<https://github.com/jestjs/jest/tree/main/packages/jest-each>, MIT): the
 * placeholder set, the interpolation rules, and the tagged-template table form
 * are its; the code is this file's.
 */
export class EachNames {
  //
  // Static members
  //

  /**
   * Formats a test's name from its `each` template, with Jest's `%s`-style
   * placeholders and `$key` references into an object row. A value shown by
   * `%j`, `%o`, `%p`, or a `$key` reference is rendered with
   * `JSON.stringify()` (in {@link #stringify} for the last two), so that a
   * name reads as Jest prints it under Node: this reproduces Jest's own
   * output, and is not a rendering of the value in this project's manner.
   *
   * @param {string} name The template.
   * @param {Array<*>} args The row's arguments, which the value placeholders
   *   take in order.
   * @param {?object} row The row as an object, for `$key` references, or
   *   `null` if the row is not one.
   * @param {number} index The row's index in its table, which `%#` gives.
   * @returns {string} The name.
   */
  static nameOf(name, args, row, index) {
    let argIndex = 0;
    let result = name.replace(/%[spdifjo%#]/g, (spec) => {
      if (spec === '%%') {
        return '%';
      } else if (spec === '%#') {
        return String(index);
      }
      const arg = args[argIndex++];
      switch (spec) {
        case '%j':
        case '%o': return JSON.stringify(arg);
        case '%p': return EachNames.#stringify(arg);
        default:   return String(arg);
      }
    });

    if (row !== null) {
      result = result.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, key) => {
        return (key in row) ? EachNames.#stringify(row[key]) : match;
      });
    }

    return result;
  }

  /**
   * Turns an `each` table (an array, or a tagged template's parts) into rows,
   * each `{ args, row }`: the arguments to call with, and the object (if any)
   * that `$key` references in the name resolve against.
   *
   * @param {*} table The table: an array of rows, or a tagged template's
   *   strings.
   * @param {Array<*>} templateValues A tagged template's values, or an empty
   *   array for an array table.
   * @returns {Array<{ args: Array<*>, row: ?object }>} The rows.
   */
  static rowsOf(table, templateValues) {
    if (Array.isArray(table) && !('raw' in table)) {
      return table.map((entry) => {
        const isObject = (entry !== null) && (typeof entry === 'object')
          && !Array.isArray(entry);
        return {
          args: Array.isArray(entry) ? entry : [entry],
          row:  isObject ? entry : null
        };
      });
    }

    return EachNames.#tableFromTemplate(table, templateValues)
      .map((row) => ({ args: [row], row }));
  }

  /**
   * Renders a value as Jest shows it in a test's name: a string quoted as
   * JSON text, a `bigint` with its `n`, and anything else as
   * `JSON.stringify()` gives it, or as `String()` does where that gives
   * nothing or throws.
   *
   * @param {*} value The value.
   * @returns {string} Its rendering.
   */
  static #stringify(value) {
    switch (typeof value) {
      case 'string': {
        return JSON.stringify(value);
      }

      case 'bigint': {
        return `${value}n`;
      }

      case 'undefined': {
        return 'undefined';
      }

      case 'symbol': {
        return value.toString();
      }

      default: {
        try {
          return JSON.stringify(value) ?? String(value);
        } catch {
          return String(value);
        }
      }
    }
  }

  /**
   * Parses a tagged-template table (`` test.each`a | b\n${1} | ${2}` ``) into
   * rows, each an object keyed by the header names.
   *
   * @param {ReadonlyArray<string>} strings The template's strings.
   * @param {Array<*>} values The template's values.
   * @returns {Array<object>} The rows.
   */
  static #tableFromTemplate(strings, values) {
    const headers = strings[0].trim().split(/\s*\|\s*/);
    const rows    = [];
    const perRow  = headers.length;

    for (let i = 0; i < values.length; i += perRow) {
      /** @type {{ [key: string]: * }} */
      const row = {};
      headers.forEach((header, j) => {
        row[header] = values[i + j];
      });
      rows.push(row);
    }

    return rows;
  }

  static {
    Object.freeze(this);
  }
}
