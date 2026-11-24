/**
 * The dependency graph of a tree of `@this/*` packages, and its rendering as
 * a Graphviz (DOT) file for the development docs. Runtime-neutral (no file
 * access): callers hand in each package's dependencies.
 */
export class PackageGraph {
  /**
   * @type {Map<string, Set<string>>} Each package's dependencies,
   * by package name, the names sorted.
   */
  #deps;

  /**
   * Constructs an instance.
   *
   * @param {Map<string, Iterable<string>>} deps Each package's dependencies,
   *   by package name (the directory name, without `@this/`). Every
   *   dependency must itself be a key.
   */
  constructor(deps) {
    // A map's keys are distinct, so no two compare equal.
    const entries = [...deps].sort(([a], [b]) => ((a < b) ? -1 : 1));

    this.#deps = new Map();

    for (const [name, given] of entries) {
      const these = [...given].sort();

      for (const dep of these) {
        if (!deps.has(dep)) {
          throw new Error(`Package \`${name}\` depends on unknown \`${dep}\`.`);
        }
      }

      this.#deps.set(name, new Set(these));
    }

    Object.freeze(this);
  }

  /**
   * @returns {number} The number of dependencies, summed over the packages.
   */
  get edgeCount() {
    let result = 0;

    for (const these of this.#deps.values()) {
      result += these.size;
    }

    return result;
  }

  /**
   * @returns {Array<string>} The package names, sorted.
   */
  get names() {
    return [...this.#deps.keys()];
  }

  /**
   * Gets the dependencies of a package, sorted.
   *
   * @param {string} name The package name.
   * @returns {Array<string>} Its dependencies.
   * @throws {Error} Thrown if there is no such package.
   */
  depsOf(name) {
    const these = this.#deps.get(name);

    if (these === undefined) {
      throw new Error(`No package \`${name}\`.`);
    }

    return [...these];
  }

  /**
   * Gets the transitive reduction of this graph: the same packages, with each
   * dependency that some other dependency of the same package already implies
   * left out. The graph must have no cycle, which `check-deps.js` checks.
   *
   * @returns {PackageGraph} The reduction.
   */
  reduced() {
    const reach = new Map();

    const reachOf = (name) => {
      let result = reach.get(name);

      if (result === undefined) {
        result = new Set();
        reach.set(name, result);

        for (const dep of this.depsOf(name)) {
          result.add(dep);

          for (const further of reachOf(dep)) {
            result.add(further);
          }
        }
      }

      return result;
    };

    const result = new Map();

    for (const [name, these] of this.#deps) {
      const kept = [];

      for (const dep of these) {
        const implied = [...these].some(
          (other) => (other !== dep) && reachOf(other).has(dep));

        if (!implied) {
          kept.push(dep);
        }
      }

      result.set(name, kept);
    }

    return new PackageGraph(result);
  }

  /**
   * Renders this graph as a DOT file: one node per package and one edge per
   * dependency, pointing from a package to what it depends on, so that a
   * package is drawn above its dependencies. The text depends only on the
   * graph, everything in it sorted.
   *
   * @param {ReadonlyArray<string>} header The text of the comment at the top,
   *   one string per line, without the comment marker.
   * @returns {string} The DOT text, ending with a newline.
   */
  toDot(header) {
    const lines = [
      ...header.map((line) => (line === '') ? '//' : `// ${line}`),
      '',
      'digraph packages {',
      '  rankdir = TB;',
      '  node [shape = box, fontname = "Helvetica", fontsize = 12];',
      '  edge [arrowsize = 0.7];',
      ''
    ];

    for (const name of this.names) {
      lines.push(`  "${name}";`);
    }

    lines.push('');

    for (const name of this.names) {
      for (const dep of this.depsOf(name)) {
        lines.push(`  "${name}" -> "${dep}";`);
      }
    }

    lines.push('}');

    return `${lines.join('\n')}\n`;
  }

  static {
    Object.freeze(this);
  }
}
