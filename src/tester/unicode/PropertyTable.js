/**
 * The properties of every code point, in the form in which the library carries
 * them: a row for each distinct combination of values which some character has,
 * and the runs of consecutive code points with the same row. There are few
 * enough of either that the two are small, though there are over a million code
 * points. Runtime-neutral.
 */
export class PropertyTable {
  /**
   * @type {ReadonlyArray<ReadonlyArray<string|boolean>>} The rows, in the order
   *   in which a code point first has each.
   */
  #rows;

  /**
   * @type {ReadonlyArray<number>} The runs, in order: for each, how many code
   *   points it has, and then the index of their row.
   */
  #runs;

  /**
   * Constructs an instance.
   *
   * @param {Array<Array<string|boolean>>} columns The columns, one for each
   *   property, each with the property's value for every code point, in order.
   */
  constructor(columns) {
    const rows    = [];
    const runs    = [];
    const indexes = new Map();
    let   last    = -1;

    for (let codePoint = 0; codePoint < columns[0].length; codePoint++) {
      const row = columns.map((column) => column[codePoint]);
      const key = row.join(';');
      let   index = indexes.get(key);

      if (index === undefined) {
        index = rows.length;
        rows.push(Object.freeze(row));
        indexes.set(key, index);
      }

      if (index === last) {
        runs[runs.length - 2]++;
      } else {
        runs.push(1, index);
        last = index;
      }
    }

    this.#rows = Object.freeze(rows);
    this.#runs = Object.freeze(runs);

    Object.freeze(this);
  }

  /**
   * @returns {ReadonlyArray<ReadonlyArray<string|boolean>>} The rows, each a
   * value for each column.
   */
  get rows() {
    return this.#rows;
  }

  /**
   * @returns {ReadonlyArray<number>} The runs of code points, in order from
   * `U+0000`: for each, how many code points it has, and then the index of
   * their row.
   */
  get runs() {
    return this.#runs;
  }

  static {
    Object.freeze(this);
  }
}
