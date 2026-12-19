/** @typedef {import('./CaseFile.js').SourceFile} SourceFile */

/**
 * The `labs` conformance fixtures this project imports: which they are,
 * where their copies live under `conformance/`, and how a copy is parsed
 * and checked. The copies (and the provenance file beside them, which
 * `sync-labs-fixtures.js` writes) are the record of exactly what was
 * imported; this module has no filesystem access of its own, so that the
 * unit tests can use it in the browser, where the copies arrive through the
 * generated `CONFORMANCE_FILES` module.
 */
export class LabsFixtures {
  //
  // Static members
  //

  /** @type {string} The directory under `conformance/` holding the copies. */
  static DIR = 'labs';

  /**
   * @type {string} Name of the provenance file, in {@link LabsFixtures.DIR}.
   */
  static PROVENANCE_NAME = 'provenance.json';

  /**
   * @type {{ name: string, from: string }} The FVJ1 conformance fixture:
   * the copy's file name, and its path within `labs`.
   */
  static FVJ1 = Object.freeze({
    name: 'fvj1-fixture.json',
    from: 'base/data-model/test/fixtures/fvj1-conformance.json'
  });

  /**
   * @type {{ name: string, from: string }} The hash conformance fixture: the
   * copy's file name, and its path within `labs`.
   */
  static HASH = Object.freeze({
    name: 'hash-fixture.json',
    from: 'base/data-model/test/fixtures/hash-conformance.json'
  });

  /** @type {ReadonlyArray<{ name: string, from: string }>} All the fixtures. */
  static ALL = Object.freeze([LabsFixtures.FVJ1, LabsFixtures.HASH]);

  /**
   * Gets the path of a fixture copy, or of the provenance file, relative to
   * the conformance directory (with `/` as the separator, as the generated
   * file module and the loader use).
   *
   * @param {{ name: string }|string} which A fixture, or a file name.
   * @returns {string} The relative path.
   */
  static relativePathOf(which) {
    const name = (typeof which === 'string') ? which : which.name;

    return `${LabsFixtures.DIR}/${name}`;
  }

  /**
   * Parses the text of a fixture copy, checking that it has the shape every
   * fixture shares: a `cases` array of objects, each with a `name` (unique
   * among them) and a `text`.
   *
   * @param {string} text The JSON text.
   * @param {string} name The fixture's name, for error messages.
   * @returns {{ cases: Array<object> }} The fixture.
   * @throws {Error} Thrown if the text is not a fixture.
   */
  static parse(text, name) {
    let fixture;

    try {
      fixture = JSON.parse(text);
    } catch (e) {
      throw new Error(`${name}: not JSON: ${e}`);
    }

    if (!Array.isArray(fixture?.cases)) {
      throw new Error(`${name}: no \`cases\` array.`);
    }

    const names = new Set();

    for (const [i, c] of fixture.cases.entries()) {
      if ((c === null) || (typeof c !== 'object')) {
        throw new Error(`${name}: case ${i} is not an object.`);
      } else if (typeof c.name !== 'string') {
        throw new Error(`${name}: case ${i} has no \`name\`.`);
      } else if (typeof c.text !== 'string') {
        throw new Error(`${name}: case \`${c.name}\` has no \`text\`.`);
      } else if (names.has(c.name)) {
        throw new Error(`${name}: duplicate case name \`${c.name}\`.`);
      }

      names.add(c.name);
    }

    return fixture;
  }

  /**
   * Parses the provenance file's text, checking its shape.
   *
   * @param {string} text The JSON text.
   * @returns {{ labs: { commit: string, ref: string, date: string },
   *   files: { [name: string]: { from: string, sha256: string, cases: number }
   *   } }} The provenance.
   * @throws {Error} Thrown if the text is not a provenance file.
   */
  static parseProvenance(text) {
    const name = LabsFixtures.PROVENANCE_NAME;
    let   provenance;

    try {
      provenance = JSON.parse(text);
    } catch (e) {
      throw new Error(`${name}: not JSON: ${e}`);
    }

    const { labs, files } = provenance ?? {};

    if (typeof labs?.commit !== 'string') {
      throw new Error(`${name}: no \`labs.commit\`.`);
    } else if ((files === null) || (typeof files !== 'object')) {
      throw new Error(`${name}: no \`files\`.`);
    }

    for (const fixture of LabsFixtures.ALL) {
      const entry = files[fixture.name];

      if (typeof entry?.sha256 !== 'string') {
        throw new Error(`${name}: no \`files.${fixture.name}.sha256\`.`);
      } else if (!Number.isInteger(entry.cases)) {
        throw new Error(`${name}: no \`files.${fixture.name}.cases\`.`);
      }
    }

    return provenance;
  }

  /**
   * Finds and parses a fixture copy among loaded conformance files, as the
   * generated `CONFORMANCE_FILES` module or `loadFiles()` provides them.
   *
   * @param {ReadonlyArray<SourceFile>} files The files.
   * @param {{ name: string }} fixture The fixture.
   * @returns {{ cases: Array<object> }} The fixture.
   * @throws {Error} Thrown if the copy is not among the files.
   */
  static fromFiles(files, fixture) {
    return LabsFixtures.parse(
      LabsFixtures.#textFromFiles(files, fixture.name), fixture.name);
  }

  /**
   * Finds and parses the provenance file among loaded conformance files.
   *
   * @param {ReadonlyArray<SourceFile>} files The files.
   * @returns {object} The provenance, as {@link LabsFixtures.parseProvenance}
   *   returns it.
   * @throws {Error} Thrown if the file is not among the files.
   */
  static provenanceFromFiles(files) {
    return LabsFixtures.parseProvenance(
      LabsFixtures.#textFromFiles(files, LabsFixtures.PROVENANCE_NAME));
  }

  /**
   * Gets the text of a named file among loaded conformance files.
   *
   * @param {ReadonlyArray<SourceFile>} files The files.
   * @param {string} name The file name, within {@link LabsFixtures.DIR}.
   * @returns {string} The text.
   * @throws {Error} Thrown if the file is not among the files, or is not
   *   a regular file of valid UTF-8.
   */
  static #textFromFiles(files, name) {
    const path  = LabsFixtures.relativePathOf(name);
    const found = files.find((f) => f.path === path);

    if (found === undefined) {
      throw new Error(`No \`${path}\` among the conformance files.`);
    } else if (found.text === null) {
      throw new Error(`${path}: Not a regular file of valid UTF-8.`);
    }

    return found.text;
  }

  static {
    Object.freeze(this);
  }
}
