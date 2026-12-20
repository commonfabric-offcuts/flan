import { ClassRenderer } from './ClassRenderer.js';
import { DocText } from './DocText.js';
import { KindRenderer } from './KindRenderer.js';
import { LayoutUtil } from './LayoutUtil.js';
import { MarkdownFiller } from './MarkdownFiller.js';
import { PageAnchors } from './PageAnchors.js';
import { PageLinks } from './PageLinks.js';
import { ReferenceConst } from './ReferenceConst.js';
import { ReferenceFunction } from './ReferenceFunction.js';

/**
 * @typedef {import('./ReferenceNamespace.js').ReferenceNamespace}
 *   ReferenceNamespace
 */
/** @typedef {ReferenceConst|ReferenceFunction} ReferenceExport */

/**
 * The rendering of the reference's model as Markdown: a page for each
 * namespace and for each class (see `ClassRenderer`), and the index of them.
 * Everything about the layout of the rest is here, and nothing here depends on
 * how the model was made. Runtime-neutral: the result is the pages' texts, by
 * path.
 *
 * The notation of the signatures and the types is the docs' (see "Form" in
 * `docs/development/documentation-guidelines.md`).
 */
export class ReferenceRenderer {
  /** @type {ReadonlyArray<ReferenceNamespace>} The namespaces, in order. */
  #namespaces;

  /**
   * @type {ReadonlyArray<string>} The `core:` sources which no module gives
   * anything to and no skeleton declares, and which so have no page, sorted.
   */
  #sourcesWithNoPage;

  /** @type {PageLinks} The links from the docs' text. */
  #links;

  /**
   * Constructs an instance.
   *
   * @param {Array<ReferenceNamespace>} namespaces The namespaces, in the order
   *   the index has them.
   * @param {Array<string>} sourcesWithNoPage The `core:` sources which have
   *   no namespace among them.
   */
  constructor(namespaces, sourcesWithNoPage) {
    this.#namespaces        = Object.freeze([...namespaces]);
    this.#sourcesWithNoPage = Object.freeze([...sourcesWithNoPage].sort());
    this.#links             = new PageLinks(new Map(namespaces.flatMap((ns) => {
      const path = ReferenceRenderer.#pathOf(ns);

      return [
        ...ns.parts.map(({ sourcePath }) =>
          /** @type {[string, string]} */ ([sourcePath, path])),
        ...ns.classes.map((cls) => /** @type {[string, string]} */ (
          [cls.sourcePath, ClassRenderer.pathOf(path, cls.name)]))
      ];
    })));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Renders every page.
   *
   * @returns {Map<string, string>} The text of each, by its path relative to
   *   the project directory.
   */
  render() {
    return new Map([
      [ReferenceRenderer.#INDEX_PATH, this.#index()],
      ...this.#namespaces.flatMap((ns) => [
        /** @type {[string, string]} */ (
          [ReferenceRenderer.#pathOf(ns), this.#page(ns)]),
        ...this.#classPages(ns)
      ])
    ]);
  }

  /**
   * Renders the list of a namespace's classes, as its page has it, with the
   * names of the ones which have no page.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {Array<string>} The lines, none if it has no classes.
   */
  #classList(namespace) {
    const { classes, undeclaredClassNames } = namespace;
    const path  = ReferenceRenderer.#pathOf(namespace);
    const lines = [];

    if ((classes.length + undeclaredClassNames.length) === 0) {
      return [];
    }

    for (const cls of ReferenceRenderer.#sorted(classes)) {
      const { name, sourcePath, doc } = cls;
      const page     = ClassRenderer.pathOf(path, name);
      const sentence =
        new DocText(this.#links.rewrite(doc, sourcePath, path)).firstSentence;

      lines.push(...MarkdownFiller.fill(
        `* [\`${name}\`](${PageLinks.relative(path, page)}): ${sentence}`));
    }

    if (undeclaredClassNames.length !== 0) {
      lines.push('', ...MarkdownFiller.fill('These others have no page here. '
        + `The manual's ${ReferenceRenderer.#classTreeLink(path)} has a link `
        + 'to what it states about each one.'), '');

      for (const name of undeclaredClassNames) {
        lines.push(`* ${LayoutUtil.codeSpan(name)}`);
      }
    }

    return ['', '## Classes', '', ...lines.slice(lines[0] === '' ? 1 : 0)];
  }

  /**
   * Renders the page of each of a namespace's classes.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {Array<[string, string]>} Each page's path and text.
   */
  #classPages(namespace) {
    const sourcePage = ReferenceRenderer.#pathOf(namespace);
    const context    = {
      source:     namespace.source,
      sourcePage,
      documented: new Map(namespace.classes.map((cls) => [cls.name, cls])),
      links:      this.#links
    };

    return namespace.classes.map((cls) => [
      ClassRenderer.pathOf(sourcePage, cls.name),
      new ClassRenderer(cls, context).render()
    ]);
  }

  /**
   * Renders the index.
   *
   * @returns {string} Its text.
   */
  #index() {
    const path       = ReferenceRenderer.#INDEX_PATH;
    const coreManual = ReferenceRenderer.#manualLink(path, 'core');
    const itemsOf    = (scheme) => this.#namespaces
      .filter((ns) => ns.scheme === scheme)
      .flatMap((ns) => this.#indexItem(ns));
    const lines      = [
      LayoutUtil.marker('the modules in `src/flan-system/`'),
      '',
      'Reference',
      '=========',
      '',
      ...MarkdownFiller.fill('The namespaces a Flan program imports from, and '
        + 'what each one exports. Each page is made from doc comments in Flan: '
        + 'those of the namespace\'s source, or, for one which is built in, '
        + 'those of a skeleton which declares it. The manual\'s page on '
        + `[import sources](${PageLinks.relative(path,
          ReferenceRenderer.#MANUAL_PATH)}) covers importing.`),
      '',
      '## `core:`',
      '',
      ...MarkdownFiller.fill('Any program can import from these, and from '
        + '`core:` itself, which binds each one by its name.'),
      '',
      ...itemsOf('core')
    ];

    if (this.#sourcesWithNoPage.length !== 0) {
      lines.push('', ...MarkdownFiller.fill('These others, which are built in, '
        + `have no page here. ${coreManual} in the manual states what each one `
        + 'holds, with a link to its documentation.'), '');

      for (const source of this.#sourcesWithNoPage) {
        lines.push(`* ${LayoutUtil.codeSpan(source)}`);
      }
    }

    lines.push(
      '', '## `sys:`', '',
      ...MarkdownFiller.fill(ReferenceRenderer.#internalNotice(path,
        'These namespaces are', 'any of them', 'They')),
      '', ...itemsOf('sys'));

    return LayoutUtil.textOf(lines);
  }

  /**
   * Renders the index's item for one namespace: the first sentence of its
   * doc, and its classes.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {Array<string>} The lines.
   */
  #indexItem(namespace) {
    const from = ReferenceRenderer.#INDEX_PATH;
    const page = ReferenceRenderer.#pathOf(namespace);
    const doc  = this.#links.rewrite(namespace.doc, namespace.sourcePath, from);
    const { classes, undeclaredClassNames } = namespace;
    const lines = MarkdownFiller.fill(
      `* [\`${namespace.source}\`](${PageLinks.relative(from, page)}): `
        + `${new DocText(doc).firstSentence}`);

    if (classes.length !== 0) {
      const links = ReferenceRenderer.#sorted(classes).map(({ name }) => {
        const path = PageLinks.relative(from, ClassRenderer.pathOf(page, name));

        return `[\`${name}\`](${path})`;
      });

      lines.push(...MarkdownFiller.fill(`  * Classes: ${links.join(', ')}`));
    }

    if (undeclaredClassNames.length !== 0) {
      lines.push(...MarkdownFiller.fill('  * Classes with no page here, which '
        + `the manual's ${ReferenceRenderer.#classTreeLink(from)} has links `
        + `for: ${LayoutUtil.listOf(undeclaredClassNames)}`));
    }

    return lines;
  }

  /**
   * Renders the page of one namespace: what to import, for a source which a
   * program can import from, or else the notice that it is internal; a link to
   * the module's file, as the source or as a skeleton, or to both; its doc; a
   * summary of the exports; the list of the classes, each of which has a page
   * of its own; then an entry for each export, the constants before the
   * functions, and each of the two in the order of
   * {@link LayoutUtil.compareNames}; and then a section for each kind of value
   * which has methods of its own (see `KindRenderer`), in the order of its
   * first constant.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {string} Its text.
   */
  #page(namespace) {
    const { source, scheme, parts } = namespace;
    const path     = ReferenceRenderer.#pathOf(namespace);

    // The links of each export's doc are relative to the file it is in.
    const pathFrom = new Map(parts.flatMap((part) =>
      part.exports.map((item) => [item, part.sourcePath])));
    const linkedOf = (sourcePath) =>
      (text) => this.#links.rewrite(text, sourcePath, path);
    const exports  = ReferenceRenderer.#sorted([...pathFrom.keys()]);
    const kindOf   = new Map(parts.flatMap(({ kinds, sourcePath }) =>
      kinds.flatMap((kind) => {
        const renderer = new KindRenderer(kind, linkedOf(sourcePath));

        return kind.constantNames.map((name) =>
          /** @type {[string, KindRenderer]} */ ([name, renderer]));
      })));
    const kinds    = new Set(exports.flatMap(({ name }) =>
      kindOf.get(name) ?? []));
    const title    = `\`${source}\``;
    const lines    = [
      LayoutUtil.marker(
        parts.map(({ sourcePath }) => `\`${sourcePath}\``).join(' and ')),
      '', title, '='.repeat(title.length)
    ];
    /** @type {Array<[string, Array<ReferenceExport>]>} */
    const sections = [
      ['Constants', exports.filter((item) => item instanceof ReferenceConst)],
      ['Functions', exports.filter((item) => item instanceof ReferenceFunction)]
    ];

    if (scheme === 'sys') {
      lines.push('', ...MarkdownFiller.fill(ReferenceRenderer.#internalNotice(
        path, 'This namespace is', 'it', 'It')));
    } else {
      lines.push(
        '', '```scala', ReferenceRenderer.#importOf(namespace, exports), '```');
    }

    lines.push(
      '', ...ReferenceRenderer.#sourceLine(namespace),
      '',
      ...MarkdownFiller.fill(linkedOf(namespace.sourcePath)(namespace.doc)));

    const anchors   = new PageAnchors();
    const classList = this.#classList(namespace);
    const summary   = [];
    const entries   = [];

    anchors.add(title);

    if (exports.length !== 0) {
      anchors.add('Summary');
    }

    if (classList.length !== 0) {
      anchors.add('Classes');
    }

    for (const [heading, items] of sections) {
      if (items.length === 0) {
        continue;
      }

      anchors.add(heading);
      entries.push('', `## ${heading}`);

      for (const item of items) {
        const linked       = linkedOf(pathFrom.get(item));
        const isFunction   = (item instanceof ReferenceFunction);
        const entryHeading = `\`${item.name}${isFunction ? '()' : ''}\``;
        const anchor       = anchors.add(entryHeading);
        const brief        = ReferenceRenderer.#briefOf(item);
        const sentence     = new DocText(linked(item.doc)).firstSentence;

        summary.push(...MarkdownFiller.fill(
          `* [\`${brief}\`](#${anchor}): ${sentence}`));
        entries.push('', `### ${entryHeading}`, ...((item instanceof ReferenceFunction)
          ? LayoutUtil.functionEntry(item, linked)
          : ReferenceRenderer.#constEntry(
            item, linked, kindOf.get(item.name)?.methodList())));
      }
    }

    for (const kind of kinds) {
      summary.push(...kind.summary());
      entries.push(...kind.section());
    }

    if (exports.length !== 0) {
      lines.push('', '## Summary', '', ...summary);
    }

    lines.push(...classList);

    return LayoutUtil.textOf([...lines, ...entries]);
  }

  //
  // Static members
  //

  /** @type {string} The directory of the reference. */
  static DIR = 'docs/reference';

  /** @type {string} The path of the index. */
  static #INDEX_PATH = `${ReferenceRenderer.DIR}/README.md`;

  /** @type {string} The path of the manual's page on import sources. */
  static #MANUAL_PATH = 'docs/manual/runtime/imports.md';

  /**
   * Writes an export as the summary has it: a constant's name, or a
   * function's with its arguments, with no types.
   *
   * @param {ReferenceExport} item The export.
   * @returns {string} The text.
   */
  static #briefOf(item) {
    if (item instanceof ReferenceConst) {
      return item.name;
    }

    return `${item.name}${LayoutUtil.briefArgsOf(item)}`;
  }

  /**
   * Renders the entry of one constant.
   *
   * @param {ReferenceConst} item The constant.
   * @param {(text: string) => string} linked Function which rewrites a doc's
   *   links for the page.
   * @param {Array<string>} [methodList] The lines which list its own methods,
   *   by default none.
   * @returns {Array<string>} The lines after the entry's heading.
   */
  static #constEntry({ name, type, isOptional, doc }, linked, methodList) {
    const signature =
      (type === null) ? null : LayoutUtil.typed(name, type, isOptional);

    return LayoutUtil.valueEntry(doc, signature, linked, methodList);
  }

  /**
   * Makes a link to the manual's class tree, which lists every built-in class
   * with a link to what the manual states about it.
   *
   * @param {string} path The path of the page it is for.
   * @returns {string} The link.
   */
  static #classTreeLink(path) {
    const manual = PageLinks.relative(path, 'docs/manual/runtime/class.md');

    return `[class tree](${manual}#the-class-tree)`;
  }

  /**
   * Writes the import of what a page documents: by name, if that fits on a
   * line; or else, for a namespace with many exports, or with classes, each of
   * whose pages has its import, of the namespace. A constant whose name the
   * universal prelude binds is given another, with the scheme's before it.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @param {Array<ReferenceExport>} exports Its exports, in the page's order.
   * @returns {string} The import.
   */
  static #importOf({ name, scheme, source, classes }, exports) {
    const names  = exports.map((item) =>
      ((item instanceof ReferenceConst) && item.isInPrelude)
        ? `${item.name}: ${scheme}${item.name[0].toUpperCase()}${
          item.name.slice(1)}`
        : item.name);
    const byName = `import { ${names.join(', ')} } from ${source}`;

    return ((names.length !== 0) && (classes.length === 0)
        && (byName.length <= MarkdownFiller.WIDTH))
      ? byName
      : `import ${name} from ${source}`;
  }

  /**
   * Writes the notice of what is internal to the implementation.
   *
   * @param {string} path The path of the page it is for.
   * @param {string} subject What is, with its verb.
   * @param {string} object The same, as what is imported.
   * @param {string} pronoun The same, as what can change.
   * @returns {string} The notice.
   */
  static #internalNotice(path, subject, object, pronoun) {
    return `**Internal:** ${subject} part of the implementation. Only the `
      + `system's own Flan can import from ${object}, and no program of a `
      + `user's can. ${pronoun} can change at any time. See `
      + `${ReferenceRenderer.#manualLink(path, 'sys')} in the manual.`;
  }

  /**
   * Makes a link to what the manual states about a scheme.
   *
   * @param {string} path The path of the page it is for.
   * @param {string} scheme The scheme.
   * @returns {string} The link.
   */
  static #manualLink(path, scheme) {
    const manual = PageLinks.relative(path, ReferenceRenderer.#MANUAL_PATH);

    return `[\`${scheme}:\`](${manual}#${scheme})`;
  }

  /**
   * Gets the path of a namespace's page.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {string} The path.
   */
  static #pathOf({ scheme, name }) {
    return `${ReferenceRenderer.DIR}/${scheme}/${name}.md`;
  }

  /**
   * Sorts things by their names, in the order of
   * {@link LayoutUtil.compareNames}.
   *
   * @template {{ name: string }} T
   * @param {ReadonlyArray<T>} items The things.
   * @returns {Array<T>} The same, sorted.
   */
  static #sorted(items) {
    return items.toSorted((a, b) => LayoutUtil.compareNames(a.name, b.name));
  }

  /**
   * Writes the line which has the files that a page is made from.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {Array<string>} The line, over as many as it needs.
   */
  static #sourceLine(namespace) {
    const { sourcePath, isSkeleton, skeleton } = namespace;
    const path       = ReferenceRenderer.#pathOf(namespace);
    const fileLink   = PageLinks.relative(path, sourcePath);
    const sourceLink = `[\`${sourcePath}\`](${fileLink})`;

    if (isSkeleton) {
      return ['Source: built in, and declared for these docs by a '
        + `[skeleton](${fileLink})`];
    } else if (skeleton === null) {
      return [`Source: ${sourceLink}`];
    }

    const names        = skeleton.exports.map((item) => item.name);
    const listed       = LayoutUtil.listOf(
      names.sort(LayoutUtil.compareNames));
    const isOne        = (names.length === 1);
    const skeletonLink = PageLinks.relative(path, skeleton.sourcePath);

    return MarkdownFiller.fill(`Source: ${sourceLink}, but for ${listed}, `
      + `which ${isOne ? 'is' : 'are'} built in, and declared for these docs by `
      + `a [skeleton](${skeletonLink})`);
  }

  static {
    Object.freeze(this);
  }
}
