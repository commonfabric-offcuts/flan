import { DocText } from './DocText.js';
import { RecordFields } from './RecordFields.js';
import { SkeletonUtil } from './SkeletonUtil.js';

/** @typedef {import('./GuardValues.js').GuardValues} GuardValues */
/** @typedef {import('./ModuleReader.js').ReaderLibrary} ReaderLibrary */
/** @typedef {import('./ModuleText.js').ModuleText} ModuleText */
/** @typedef {import('./RecordFields.js').TypeRecordField} TypeRecordField */

/**
 * The checks of a constant which a skeleton declares, against the built-in
 * member itself. Its value is there to ask, so they are of what its guard
 * accepts, and, for a record, of the fields which its doc lists (see
 * `RecordFields`): that they are the ones it has, each a value of the class the
 * doc gives it. They also check the constant's form. What a doc's text states
 * of a value is not checked. Runtime-neutral.
 */
export class ConstChecker {
  /** @type {ReaderLibrary} The library. */
  #library;

  /** @type {ModuleText} The skeleton's text. */
  #text;

  /** @type {GuardValues} Its guards. */
  #guardValues;

  /** @type {*} The constant's `VarDef` node. */
  #node;

  /** @type {*} The built-in member. */
  #value;

  /**
   * @type {boolean} Whether its guard is a class which the skeleton declares,
   * which `KindChecker` checks, and which there is no such value as to ask.
   */
  #isOfKind;

  /** @type {Array<string>} The problems found so far. */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {ReaderLibrary} library The library.
   * @param {{ text: ModuleText, guardValues: GuardValues, node: *,
   *   value: *, isOfKind: boolean }} fields The skeleton, and the constant (see
   *   the fields). If the constant has a guard, it is one which has a type.
   */
  constructor(library, { text, guardValues, node, value, isOfKind }) {
    this.#library     = library;
    this.#text        = text;
    this.#guardValues = guardValues;
    this.#node        = node;
    this.#value       = value;
    this.#isOfKind    = isOfKind;
    Object.freeze(this);
  }

  /**
   * Finds what is wrong with the constant.
   *
   * @returns {Array<string>} The problems, each a clause with its subject.
   */
  problems() {
    const { FabricFunction, FabricRecord } = this.#library;
    const { name, guard, opt, expr, doc }  = this.#node;
    const value = this.#value;

    if (value instanceof FabricFunction) {
      return [`Cannot declare \`${name}\` as a constant in a skeleton: the `
        + 'built-in member is a function'];
    }

    if (this.#text.textAt(expr.span) !== SkeletonUtil.VALUE) {
      this.#problems.push(`The value of \`${name}\` in a skeleton must be `
        + `\`${SkeletonUtil.VALUE}\``);
    }

    if ((guard === null) || opt) {
      this.#problems.push(`The constant \`${name}\` in a skeleton must have a `
        + 'guard, with no `?`');
    } else if (!this.#isOfKind) {
      const accepts = this.#guardValues.acceptsElseNull(guard.name, value);

      if (accepts === null) {
        this.#problems.push(`The guard \`${guard.name}\` of \`${name}\` must `
          + 'be one which can be asked about the built-in member, and not one '
          + 'which just describes a type');
      } else if (!accepts) {
        this.#problems.push(`The guard \`${guard.name}\` of \`${name}\` must `
          + 'accept the built-in member, which is of class '
          + `\`${value.className}\``);
      }
    }

    if (value instanceof FabricRecord) {
      const { description } = new DocText(doc ?? '').parts;

      this.#checkFields(
        name, name, new RecordFields(description).fields, value);
    }

    return this.#problems;
  }

  /**
   * Checks the fields a doc lists of a record, and those of the records in it
   * whose fields it lists too.
   *
   * @param {string} name The constant's name.
   * @param {string} path What has the fields, as an expression.
   * @param {ReadonlyArray<TypeRecordField>} fields The fields.
   * @param {*} record The record, a `FabricRecord`.
   */
  #checkFields(name, path, fields, record) {
    const { FabricRecord, ImportSources } = this.#library;
    const classes = ImportSources.CORE.recordElseNull('core:base');
    const listed  = new Set(fields.map(({ key }) => key));

    for (const key of record.keys()) {
      if (!listed.has(key)) {
        this.#problems.push(`The doc of \`${name}\` must list the field `
          + `\`${key}\`, which \`${path}\` has`);
      }
    }

    for (const { key, type, fields: subfields } of fields) {
      const value     = record.getElseNull(key);
      const fieldPath = `${path}[@${key}]`;

      if (value === null) {
        this.#problems.push(`The doc of \`${name}\` lists the field \`${key}\`, `
          + `which \`${path}\` does not have`);
        continue;
      }

      const cls = classes.getElseNull(type);

      if (cls === null) {
        this.#problems.push(`The doc of \`${name}\` must give \`${fieldPath}\` `
          + `a class of \`core:base\` as its type; got \`${type}\``);
      } else if (!cls.isInstance(value)) {
        this.#problems.push(`The doc of \`${name}\` gives \`${fieldPath}\` the `
          + `type \`${type}\`; it is of class \`${value.className}\``);
      } else if ((subfields.length !== 0) && (value instanceof FabricRecord)) {
        this.#checkFields(name, fieldPath, subfields, value);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
