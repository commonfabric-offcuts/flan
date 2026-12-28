/**
 * A small model of which module an import in a project leads to, and which
 * modules can be exported, from what the manual states of projects and modules,
 * for the unit tests to compare the implementation with. It takes just the
 * paths of a project's files, each a `.flan`, or a directory with a `/` after
 * it, and the names of the modules which each file exports.
 */
export class ProjectModel {
  /** @type {ReadonlySet<string>} The paths of the files. */
  #files;

  /** @type {ReadonlySet<string>} The paths of the directories. */
  #directories;

  /**
   * @type {ReadonlyMap<string, ReadonlyArray<string>>} The names of the modules
   * which a file exports, by its path.
   */
  #exports;

  /**
   * Constructs an instance.
   *
   * @param {Iterable<string>} paths The paths, from the project's directory.
   * @param {ReadonlyMap<string, ReadonlyArray<string>>} [exports] The names of
   *   the modules which each file exports, by its path; none by default.
   */
  constructor(paths, exports = new Map()) {
    const all         = [...paths];
    const directories = new Set();

    for (const path of all) {
      const parts = path.split('/').slice(0, -1);

      for (let i = 1; i <= parts.length; i++) {
        directories.add(parts.slice(0, i).join('/'));
      }
    }

    this.#files       = new Set(all.filter((path) => !path.endsWith('/')));
    this.#directories = directories;
    this.#exports     = exports;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets what there would be to export by a name, in a file which is one that
   * can export modules.
   *
   * @param {string} name The name.
   * @param {string} exporter The path of the file.
   * @returns {string} The path of the module's file, or what is wrong, as
   *   {@link #resultOf} has it.
   */
  exportOf(name, exporter) {
    return this.resultOf(`this:${name}`, exporter);
  }

  /**
   * Gets the directory of the module which a file is in, the innermost one with
   * a file of its own name.
   *
   * @param {string} path The file's path.
   * @returns {string} The directory's path, `''` for that of the project.
   */
  moduleOf(path) {
    const parts = path.split('/').slice(0, -1);

    while ((parts.length !== 0)
        && !this.#files.has(ProjectModel.#ownFileOf(parts.join('/')))) {
      parts.pop();
    }

    return parts.join('/');
  }

  /**
   * Gets what an import leads to.
   *
   * @param {string} source The import's source.
   * @param {string} importer The path of the file which has it.
   * @returns {string} The path of a module's file, or one of these, each in
   *   parentheses, for what is wrong: `(project file)`, `(second name)`,
   *   `(both)` a file and a directory, `(absent)`, `(other project)`,
   *   `(private)`, `(below a file)`, or `(directory)`, for one that isn't a
   *   module.
   */
  resultOf(source, importer) {
    const [scheme, path] = source.split(':');
    const base = {
      module:  this.moduleOf(importer),
      project: '',
      this:    importer.split('/').slice(0, -1).join('/')
    }[scheme] ?? '';
    let   at   = base;

    // The file which has to export what is looked for next, or `null` where
    // everything can be named.
    let   exporter = (scheme === 'project') ? 'project.flan' : null;

    const parts = path.split('.');

    for (const [i, part] of parts.entries()) {
      const isLast = (i === parts.length - 1);
      const outer  = at;

      at = (outer === '') ? part : `${outer}/${part}`;

      const file        = `${at}.flan`;
      const own         = ProjectModel.#ownFileOf(at);
      const isFile      = this.#files.has(file);
      const isDirectory = this.#directories.has(at);

      if (at === 'project') {
        return '(project file)';
      } else if (isFile && (file === ProjectModel.#ownFileOf(outer))) {
        return '(second name)';
      } else if (isFile && isDirectory) {
        return '(both)';
      } else if (!isFile && !isDirectory) {
        return '(absent)';
      } else if (isDirectory && this.#files.has(`${at}/project.flan`)) {
        return '(other project)';
      } else if (isDirectory && this.#files.has(own)
          && this.#directories.has(own.replace(/[.]flan$/, ''))) {
        return '(both)';
      }

      const isModule = isFile || this.#files.has(own);

      if (isLast && !isModule) {
        return '(directory)';
      } else if ((exporter !== null)
          && !(isModule && this.#exports.get(exporter)?.includes(part))) {
        return '(private)';
      } else if (isLast) {
        return isFile ? file : own;
      } else if (isFile) {
        return '(below a file)';
      }

      exporter = isModule ? own : exporter;
    }

    throw new Error('Cannot be reached: a source has a path.');
  }

  //
  // Static members
  //

  /**
   * Gets the path which the file of a directory's own name has.
   *
   * @param {string} directory The directory's path.
   * @returns {string} The file's.
   */
  static #ownFileOf(directory) {
    return `${directory}/${directory.split('/').at(-1)}.flan`;
  }

  static {
    Object.freeze(this);
  }
}
