import { HeadingAnchors } from '../lint/HeadingAnchors.js';
import { NameOrder } from '../reference/NameOrder.js';
import { ReferenceConst } from '../reference/ReferenceConst.js';
import { ReferenceFunction } from '../reference/ReferenceFunction.js';
import { SignatureText } from '../reference/SignatureText.js';
import { DocCommentReader } from './DocCommentReader.js';
import { DocNode } from './DocNode.js';
import { NodeUtil } from './NodeUtil.js';
import { ReferenceClassPage } from './ReferenceClassPage.js';
import { ReferenceEntry } from './ReferenceEntry.js';
import { SiteDoc } from './SiteDoc.js';

/**
 * @typedef {import('../reference/ReferenceClass.js').ReferenceClass}
 *   ReferenceClass
 */
/**
 * @typedef {import('../reference/ReferenceNamespace.js').ReferenceNamespace}
 *   ReferenceNamespace
 */
/** @typedef {import('./NodeUtil.js').TypeInline} TypeInline */
/** @typedef {import('./SitePaths.js').TypePageOf} TypePageOf */
/** @typedef {ReferenceConst|ReferenceFunction} ReferenceExport */

/**
 * The pages of the reference, made from its model: one for each namespace and
 * for each class (see `ReferenceClassPage`), and the index of them. Everything
 * about the layout of the rest is here, but for the entries' (see
 * `ReferenceEntry`), and nothing here depends on how the model was made.
 * Runtime-neutral.
 *
 * The prose of the doc comments is Markdown, which `DocCommentReader` reads. A
 * link in one to a module's file means the module's page.
 */
export class ReferencePages {
  /** @type {ReadonlyArray<ReferenceNamespace>} The namespaces, in order. */
  #namespaces;

  /** @type {TypePageOf} Function which gets the page of any other file. */
  #pageOf;

  /**
   * @type {ReadonlyMap<string, { cls: ReferenceClass, page: string }>} The
   * built-in classes, each with the path of its page, by name.
   */
  #classes;

  /** @type {DocCommentReader} The reader of the doc comments. */
  #docs;

  /**
   * Constructs an instance.
   *
   * @param {Array<ReferenceNamespace>} namespaces The namespaces, in the order
   *   the index has them.
   * @param {TypePageOf} pageOf Function which gets the page which stands for a
   *   file or a directory other than a module's or a skeleton's, or `null`.
   */
  constructor(namespaces, pageOf) {
    const pages = new Map(namespaces.flatMap((ns) => [
      ...ns.parts.map(({ sourcePath }) =>
        /** @type {[string, string]} */ (
          [sourcePath, ReferencePages.#placeOf(ns)])),
      ...ns.classes.map((cls) => /** @type {[string, string]} */ (
        [cls.sourcePath, ReferencePages.#placeOfClass(ns, cls)]))
    ]));

    this.#namespaces = Object.freeze([...namespaces]);
    this.#pageOf     = pageOf;
    this.#classes    = new Map(namespaces.flatMap((ns) =>
      ns.classes.map((cls) =>
        [cls.name, { cls, page: ReferencePages.#placeOfClass(ns, cls) }])));
    this.#docs       =
      new DocCommentReader((path) => pages.get(path) ?? pageOf(path));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Array<string>} The problems found in the doc comments, once the
   * pages are rendered, each with a file's path and a line.
   */
  get problems() {
    return this.#docs.problems;
  }

  /**
   * Renders every page.
   *
   * @returns {Array<SiteDoc>} The documents.
   */
  render() {
    return [
      this.#index(),
      ...this.#namespaces.flatMap((ns) => [
        this.#page(ns), ...this.#classPages(ns)
      ])
    ];
  }

  /**
   * Renders the page of each of a namespace's classes.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {Array<SiteDoc>} The documents.
   */
  #classPages(namespace) {
    const { classes, source } = namespace;
    const context = {
      source,
      sourcePage:  ReferencePages.#placeOf(namespace),
      classes:     new Map(classes.map((cls) => [cls.name, cls])),
      docs:        this.#docs,
      preludeLink: (...parts) =>
        this.#importsLink('the-universal-prelude', ...parts)
    };

    return classes.map((cls) => new ReferenceClassPage(cls, context).render());
  }

  /**
   * Makes the entry of one constant. One which is of a class that not every
   * program has, and so one whose name may mean nothing to a reader yet, has a
   * list of the class's methods, unless its doc links to the class's page, and
   * so states itself what it has of them.
   *
   * @param {ReferenceConst} item The constant.
   * @param {ReferenceNamespace} part What has it, the module or its skeleton.
   * @returns {Array<DocNode>} The blocks.
   */
  #constEntry({ name, type, isOptional, doc: text }, part) {
    const doc   = this.#docs.read(part, text);
    const found = this.#classes.get(type ?? '') ?? null;
    const links = doc.blocks
      .flatMap((block) => block.flatten())
      .filter((node) => (node.type === 'link') && node.has('page'));

    const hasList = (found !== null) && !found.cls.builtIn.isInPrelude
      && !links.some((link) =>
        (link.get('page') === found.page) && (link.get('anchor') === null));

    return ReferenceEntry.ofValue(doc,
      (type === null) ? null : SignatureText.typed(name, type, isOptional),
      hasList ? ReferenceClassPage.methodList(found.cls, found.page) : []);
  }

  /**
   * Makes a link to the manual's page on import sources.
   *
   * @param {?string} anchor The anchor there, or `null` for none.
   * @param {...TypeInline} parts What it holds.
   * @returns {DocNode} The link.
   */
  #importsLink(anchor, ...parts) {
    const path = ReferencePages.#IMPORTS_PATH;
    const page = this.#pageOf(path);

    return new DocNode('link',
      (page === null) ? { path, anchor } : { page, anchor },
      NodeUtil.inlines(parts));
  }

  /**
   * Renders the index.
   *
   * @returns {SiteDoc} The document.
   */
  #index() {
    const anchors   = new HeadingAnchors();
    const headingOf = (level, text, part = text) =>
      NodeUtil.heading(level, anchors.add(text), part);
    const listOf    = (scheme) => NodeUtil.list(this.#namespaces
      .filter((ns) => ns.scheme === scheme)
      .map((ns) => this.#indexItem(ns)));

    return new SiteDoc(ReferencePages.#INDEX_PAGE, ['src/flan-system'], [
      headingOf(1, 'Reference'),
      NodeUtil.paragraph(
        'The namespaces a Flan program imports from, and what each one '
          + 'exports. Each page is made from doc comments in Flan: those of '
          + 'the namespace\'s source, or, for one which is built in, those of '
          + 'a skeleton which declares it. The manual\'s page on ',
        this.#importsLink(null, 'import sources'), ' covers importing.'),
      headingOf(2, 'core:', NodeUtil.code('core:')),
      NodeUtil.paragraph(
        'Any program can import from these, and from ', NodeUtil.code('core:'),
        ' itself, which binds each one by its name.'),
      listOf('core'),
      headingOf(2, 'sys:', NodeUtil.code('sys:')),
      this.#internalNotice('These namespaces are', 'any of them', 'They'),
      listOf('sys')
    ]);
  }

  /**
   * Makes the index's item for one namespace: the first sentence of its doc,
   * and its classes.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {DocNode} The item.
   */
  #indexItem(namespace) {
    const { classes, doc, source } = namespace;
    const links = NameOrder.sorted(classes).map((cls) => NodeUtil.linkToPage(
      ReferencePages.#placeOfClass(namespace, cls), null,
      NodeUtil.code(cls.name)));

    return NodeUtil.item(
      NodeUtil.paragraph(
        NodeUtil.linkToPage(
          ReferencePages.#placeOf(namespace), null, NodeUtil.code(source)),
        ': ', ...this.#docs.read(namespace, doc).firstSentence),
      ...((links.length === 0)
        ? []
        : [NodeUtil.list([NodeUtil.item(
          NodeUtil.paragraph('Classes: ', ...NodeUtil.joined(links)))])]));
  }

  /**
   * Makes the notice of what is internal to the implementation.
   *
   * @param {string} subject What is, with its verb.
   * @param {string} object The same, as what is imported.
   * @param {string} pronoun The same, as what can change.
   * @returns {DocNode} The paragraph.
   */
  #internalNotice(subject, object, pronoun) {
    return NodeUtil.paragraph(
      NodeUtil.strong('Internal:'),
      ` ${subject} part of the implementation. Only the system's own Flan can `
        + `import from ${object}, and no program of a user's can. ${pronoun} `
        + 'can change at any time. See ',
      this.#importsLink('sys', NodeUtil.code('sys:')), ' in the manual.');
  }

  /**
   * Renders the page of one namespace: what to import, for a source which a
   * program can import from, or else the notice that it is internal; a link to
   * the module's file, as the source or as a skeleton, or to both; its doc; a
   * summary of the exports; the list of the classes, each of which has a page
   * of its own; and then an entry for each export, the constants before
   * the functions, and each of the two in the order of `NameOrder`.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {SiteDoc} The document.
   */
  #page(namespace) {
    const { classes, parts, scheme, source } = namespace;
    const page      = ReferencePages.#placeOf(namespace);
    const anchors   = new HeadingAnchors();
    const headingOf = (level, text, part = text) =>
      NodeUtil.heading(level, anchors.add(text), part);

    // Each export with the part which has it, since a doc is read as of the
    // file it is in.
    const exports   = NameOrder.sorted(parts.flatMap((part) =>
      part.exports.map((item) => ({ name: item.name, item, part }))));
    const constants = exports.filter(
      ({ item }) => item instanceof ReferenceConst);
    const functions = exports.filter(
      ({ item }) => item instanceof ReferenceFunction);

    // The headings are made in the order in which they are on the page, since
    // an anchor depends on the ones before it.
    const title          = headingOf(1, source, NodeUtil.code(source));
    const summaryHeading =
      (exports.length === 0) ? [] : [headingOf(2, 'Summary')];
    const classesHeading =
      (classes.length === 0) ? [] : [headingOf(2, 'Classes')];

    const summary = [];
    const entries = [];

    for (const [heading, items] of [
      /** @type {[string, typeof exports]} */ (['Constants', constants]),
      /** @type {[string, typeof exports]} */ (['Functions', functions])
    ]) {
      if (items.length !== 0) {
        entries.push(headingOf(2, heading));
      }

      for (const { name, item, part } of items) {
        const isFunction   = (item instanceof ReferenceFunction);
        const called       = isFunction ? `${name}()` : name;
        const brief        = isFunction
          ? `${name}${SignatureText.briefArgsOf(item)}`
          : name;
        const entryHeading = headingOf(3, called, NodeUtil.code(called));

        summary.push(NodeUtil.item(NodeUtil.paragraph(
          NodeUtil.linkToPage(
            page, entryHeading.get('anchor'), NodeUtil.code(brief)),
          ': ', ...this.#docs.read(part, item.doc).firstSentence)));
        entries.push(entryHeading, ...(isFunction
          ? ReferenceEntry.ofFunction(
            item, (text) => this.#docs.read(part, text))
          : this.#constEntry(item, part)));
      }
    }

    const classItems = NameOrder.sorted(classes).map((cls) =>
      NodeUtil.item(NodeUtil.paragraph(
        NodeUtil.linkToPage(ReferencePages.#placeOfClass(namespace, cls), null,
          NodeUtil.code(cls.name)),
        ': ', ...this.#docs.read(cls, cls.doc).firstSentence)));

    const blocks = [
      title,
      (scheme === 'sys')
        ? this.#internalNotice('This namespace is', 'it', 'It')
        : NodeUtil.codeBlock('flan', 'flan', ReferencePages.#importOf(
          namespace, exports.map(({ item }) => item))),
      ReferencePages.#sourceLine(namespace),
      ...this.#docs.read(namespace, namespace.doc).blocks,
      ...summaryHeading,
      ...((summary.length === 0) ? [] : [NodeUtil.list(summary)]),
      ...classesHeading,
      ...((classItems.length === 0) ? [] : [NodeUtil.list(classItems)])
    ];

    return new SiteDoc(page, parts.map(({ sourcePath }) => sourcePath),
      [...blocks, ...entries]);
  }

  //
  // Static members
  //

  /** @type {string} The path of the index. */
  static #INDEX_PAGE = 'reference/index.html';

  /** @type {string} The path of the manual's page on import sources. */
  static #IMPORTS_PATH = 'docs/manual/runtime/imports.md';

  /**
   * Gets the paths of the pages which the reference has.
   *
   * @param {Array<ReferenceNamespace>} namespaces The namespaces.
   * @returns {Array<string>} The paths.
   */
  static pagesOf(namespaces) {
    return [
      ReferencePages.#INDEX_PAGE,
      ...namespaces.flatMap((ns) => [
        ReferencePages.#placeOf(ns),
        ...ns.classes.map((cls) => ReferencePages.#placeOfClass(ns, cls))
      ])
    ];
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
        && (byName.length <= SignatureText.WIDTH))
      ? byName
      : `import ${name} from ${source}`;
  }

  /**
   * Gets the path of a namespace's page.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {string} The path.
   */
  static #placeOf({ scheme, name }) {
    return `reference/${scheme}/${name}.html`;
  }

  /**
   * Gets the path of the page of a namespace's class.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @param {ReferenceClass} cls The class.
   * @returns {string} The path.
   */
  static #placeOfClass(namespace, cls) {
    return ReferenceClassPage.placeOf(
      ReferencePages.#placeOf(namespace), cls.name);
  }

  /**
   * Makes the line which has the files that a page is made from.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {DocNode} The paragraph.
   */
  static #sourceLine({ sourcePath, isSkeleton, skeleton }) {
    const sourceLink =
      NodeUtil.linkToFile(sourcePath, NodeUtil.code(sourcePath));

    if (isSkeleton) {
      return NodeUtil.paragraph(
        'Source: built in, and declared for these docs by a ',
        NodeUtil.linkToFile(sourcePath, 'skeleton'));
    } else if (skeleton === null) {
      return NodeUtil.paragraph('Source: ', sourceLink);
    }

    const codes  = NameOrder.sorted(skeleton.exports)
      .map(({ name }) => NodeUtil.code(name));
    const listed = (codes.length <= 2)
      ? NodeUtil.joined(codes, ' and ')
      : [...NodeUtil.joined(codes.slice(0, -1)), ', and ', codes.at(-1) ?? ''];

    return NodeUtil.paragraph(
      'Source: ', sourceLink, ', but for ', ...listed,
      `, which ${(codes.length === 1) ? 'is' : 'are'} built in, and declared `
        + 'for these docs by a ',
      NodeUtil.linkToFile(skeleton.sourcePath, 'skeleton'));
  }

  static {
    Object.freeze(this);
  }
}
