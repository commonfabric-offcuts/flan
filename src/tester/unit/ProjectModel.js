/**
 * A small model of which module an import in a project leads to, from what the
 * manual states of projects and modules, for the unit tests to compare the
 * implementation with. It takes just the paths of a project's files, each a
 * `.flan`, or a directory with a `/` after it.
 */
export class ProjectModel {
  /** @type {ReadonlySet<string>} The paths of the files. */
  #files;

  /** @type {ReadonlySet<string>} The paths of the directories. */
  #directories;

  /**
   * Constructs an instance.
   *
   * @param {Iterable<string>} paths The paths, from the project's directory.
   */
  constructor(paths) {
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
    Object.freeze(this);
  }

  /**
   * Gets what an import leads to.
   *
   * @param {string} source The import's source.
   * @param {string} importer The path of the file which has it.
   * @returns {string} The path of a module's file, or one of these, each in
   *   parentheses, for what is wrong: `(project file)`, `(second name)`,
   *   `(both)` a file and a directory, `(absent)`, `(other project)`, `(below a
   *   file)`, or `(directory)`, one which is no module.
   */
  resultOf(source, importer) {
    const [scheme, path] = source.split(':');
    const near  = importer.split('/').slice(0, -1);
    const parts = [...((scheme === 'this') ? near : []), ...path.split('.')];
    let   at    = '';

    if (parts[0] === 'project') {
      return '(project file)';
    }

    for (const [i, part] of parts.entries()) {
      const isLast = (i === parts.length - 1);
      const outer  = at;

      at = (outer === '') ? part : `${outer}/${part}`;

      const file        = `${at}.flan`;
      const isFile      = this.#files.has(file);
      const isDirectory = this.#directories.has(at);

      if (isFile && (part === parts[i - 1])) {
        return '(second name)';
      } else if (isFile && isDirectory) {
        return '(both)';
      } else if (isFile) {
        return isLast ? file : '(below a file)';
      } else if (!isDirectory) {
        return '(absent)';
      } else if (this.#files.has(`${at}/project.flan`)) {
        return '(other project)';
      }

      const own = `${at}/${part}`;

      if (this.#files.has(`${own}.flan`)) {
        if (this.#directories.has(own)) {
          return '(both)';
        } else if (isLast) {
          return `${own}.flan`;
        }
      } else if (isLast) {
        return '(directory)';
      }
    }

    throw new Error('Cannot be reached: a source has a path.');
  }

  static {
    Object.freeze(this);
  }
}
