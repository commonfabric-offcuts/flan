/**
 * @typedef {{ key: string, type: string,
 *   fields: ReadonlyArray<TypeRecordField> }} TypeRecordField
 * A field of a record: its key, its type in the docs' notation, and the fields
 * which its own doc lists in turn (none, if it lists none).
 */

/**
 * The fields of a record, as its doc lists them. A guard does not state them,
 * so a doc does, with a list which ends the description (before any examples).
 * Each item begins with the field's key and type as code, and has the field's
 * doc after a `:`:
 *
 * ```
 * * `name :: String`: The name.
 * * `size :: Record`: How large it is.
 *   * `width :: Int`: The columns.
 * ```
 *
 * A list is one of fields if any item of it begins that way. Runtime-neutral.
 */
export class RecordFields {
  /** @type {string} The description before the list. */
  #description;

  /** @type {string} The list's text; empty if there is no such list. */
  #list;

  /** @type {ReadonlyArray<TypeRecordField>} The fields, in order. */
  #fields;

  /**
   * @type {Array<string>} The first line of each item which is in a list of
   * fields, but does not begin as a field does.
   */
  #malformed = [];

  /**
   * Constructs an instance.
   *
   * @param {string} description The description, with no examples.
   */
  constructor(description) {
    const lines  = description.split('\n');
    const start  = RecordFields.#listStart(lines);
    const fields = this.#fieldsIn(lines.slice(start));
    const end    = (fields.length === 0) ? lines.length : start;

    this.#description = lines.slice(0, end).join('\n').trimEnd();
    this.#list        = lines.slice(end).join('\n');
    this.#fields      = fields;
    Object.freeze(this.#malformed);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The description before the list. */
  get description() {
    return this.#description;
  }

  /** @returns {ReadonlyArray<TypeRecordField>} The fields, in order. */
  get fields() {
    return this.#fields;
  }

  /** @returns {string} The list's text; empty if there is no such list. */
  get list() {
    return this.#list;
  }

  /**
   * @returns {ReadonlyArray<string>} The first line of each item which is in a
   * list of fields, but does not begin as a field does.
   */
  get malformed() {
    return this.#malformed;
  }

  /**
   * Gets the fields of a list.
   *
   * @param {Array<string>} lines The list's lines, whose items have no
   *   indentation.
   * @returns {ReadonlyArray<TypeRecordField>} The fields; none, if it is not a
   *   list of fields.
   */
  #fieldsIn(lines) {
    /** @type {Array<{ first: string, rest: Array<string> }>} */
    const items = [];

    for (const line of lines) {
      if (line.startsWith('* ')) {
        items.push({ first: line, rest: [] });
      } else {
        // Text before a nested list's first item is of the item around it.
        items.at(-1)?.rest.push(line.replace(/^ {2}/, ''));
      }
    }

    const matches = items.map(
      ({ first }) => RecordFields.#FIELD_REGEX.exec(first));

    if (matches.every((match) => match === null)) {
      return Object.freeze([]);
    }

    const result = [];

    for (const [i, { first, rest }] of items.entries()) {
      const match = matches[i];

      if (match === null) {
        this.#malformed.push(first);
      } else {
        result.push(Object.freeze(
          { key: match[1], type: match[2], fields: this.#fieldsIn(rest) }));
      }
    }

    return Object.freeze(result);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for the start of an item which is a field. */
  static #FIELD_REGEX = /^\* `([a-zA-Z_][a-zA-Z0-9_]*) :: ([^`]+)`:(?: |$)/;

  /**
   * Finds where the list which ends a text begins.
   *
   * @param {Array<string>} lines The text's lines.
   * @returns {number} The index of its first line, or how many lines there are
   *   if no list ends the text.
   */
  static #listStart(lines) {
    let result = lines.length;

    for (let at = lines.length - 1; at >= 0; at--) {
      if (lines[at].startsWith('* ')) {
        result = at;
      } else if (!/^(?: |$)/.test(lines[at])) {
        break;
      }
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
