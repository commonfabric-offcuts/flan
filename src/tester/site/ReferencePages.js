import { HeadingAnchors } from '../lint/HeadingAnchors.js';
import { NameOrder } from '../reference/NameOrder.js';
import { PageOutline } from '../reference/PageOutline.js';
import { ReferenceConst } from '../reference/ReferenceConst.js';
import { ReferenceFunction } from '../reference/ReferenceFunction.js';
import { SignatureText } from '../reference/SignatureText.js';
import { DocCommentReader } from './DocCommentReader.js';
import { DocNode } from './DocNode.js';
import { DocSections } from './DocSections.js';
import { NodeUtil } from './NodeUtil.js';
import { ReferenceClassPage } from './ReferenceClassPage.js';
import { ReferenceEntry } from './ReferenceEntry.js';
import { SiteDoc } from './SiteDoc.js';

/**
 * @typedef {import('../reference/PageOutline.js').TypeOutlineEntry}
 *   TypeOutlineEntry
 */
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
 * The prose of the doc comments is Markdown, which `DocCommentReader` reads.
 */
export class ReferencePages {
  /** @type {ReadonlyArray<ReferenceNamespace>} The namespaces, in order. */
  #namespaces;

  /** @type {TypePageOf} Function which gets the page a link's path means. */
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
   *   file or a directory, or `null`. It has those which
   *   {@link ReferencePages.pagesOf} gives.
   */
  constructor(namespaces, pageOf) {
    this.#namespaces = Object.freeze([...namespaces]);
    this.#pageOf     = pageOf;
    this.#classes    = new Map(namespaces.flatMap((ns) =>
      ns.classes.map((cls) =>
        [cls.name, { cls, page: ReferencePages.#placeOfClass(ns, cls) }])));
    this.#docs       = new DocCommentReader(pageOf);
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
   * @param {TypeOutlineEntry['part']} part What has it, the module or its
   *   skeleton.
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
   * Makes the entry of one export.
   *
   * @param {TypeOutlineEntry} entry The entry.
   * @returns {Array<DocNode>} The blocks.
   */
  #entry({ item, part, anchor }) {
    const isFunction = (item instanceof ReferenceFunction);
    const called     = isFunction ? `${item.name}()` : item.name;

    return [
      NodeUtil.heading(3, anchor, NodeUtil.code(called)),
      ...(isFunction
        ? ReferenceEntry.ofFunction(item, (text) => this.#docs.read(part, text))
        : this.#constEntry(item, part))
    ];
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
    const sources   = [ReferencePages.#SOURCE_DIR];

    return new SiteDoc(ReferencePages.#INDEX_PAGE, sources, [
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
   * the module's file, as the source or as a skeleton, or to both; its doc,
   * with its sections, if it has any (see `DocSections`); and then the sections
   * which `PageOutline` has: a summary of the exports, the list of the classes,
   * each of which has a page of its own, and an entry for each export.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {SiteDoc} The document.
   */
  #page(namespace) {
    const { classes, parts, scheme, source } = namespace;
    const page       = ReferencePages.#placeOf(namespace);
    const outline    = PageOutline.ofNamespace(namespace);
    const sectionOf  = (name, ...blocks) => {
      const section = outline.section(name);

      return (section === null)
        ? []
        : [NodeUtil.heading(2, section.anchor, name), ...blocks];
    };
    const entriesOf  = (name) => (outline.section(name)?.entries ?? [])
      .flatMap((entry) => this.#entry(entry));
    const summary    = outline.entries.map(({ item, part, anchor }) => {
      const brief = (item instanceof ReferenceFunction)
        ? `${item.name}${SignatureText.briefArgsOf(item)}`
        : item.name;

      return NodeUtil.item(NodeUtil.paragraph(
        NodeUtil.linkToPage(page, anchor, NodeUtil.code(brief)), ': ',
        ...this.#docs.read(part, item.doc).firstSentence));
    });
    const classItems = NameOrder.sorted(classes).map((cls) =>
      NodeUtil.item(NodeUtil.paragraph(
        NodeUtil.linkToPage(ReferencePages.#placeOfClass(namespace, cls), null,
          NodeUtil.code(cls.name)),
        ': ', ...this.#docs.read(cls, cls.doc).firstSentence)));

    const exports    =
      NameOrder.sorted(parts.flatMap((part) => part.exports));
    const docParts   =
      new DocSections(this.#docs.read(namespace, namespace.doc).blocks);

    return new SiteDoc(page, parts.map(({ sourcePath }) => sourcePath), [
      NodeUtil.heading(1, outline.title, NodeUtil.code(source)),
      (scheme === 'sys')
        ? this.#internalNotice('This namespace is', 'it', 'It')
        : NodeUtil.codeBlock(
          'flan', 'flan', ReferencePages.#importOf(namespace, exports)),
      ReferencePages.#sourceLine(namespace),
      ...docParts.intro,
      ...docParts.contents(page, outline.sectionAnchors),
      ...docParts.inBody,
      ...sectionOf('Summary', NodeUtil.list(summary)),
      ...sectionOf('Classes', NodeUtil.list(classItems)),
      ...sectionOf('Constants', ...entriesOf('Constants')),
      ...sectionOf('Functions', ...entriesOf('Functions')),
      ...docParts.atEnd
    ]);
  }

  //
  // Static members
  //

  /**
   * @type {string} The path of the index, which is beside the namespaces that
   * any program can import from.
   */
  static #INDEX_PAGE = 'core/index.html';

  /** @type {string} The path of the manual's page on import sources. */
  static #IMPORTS_PATH = 'docs/manual/runtime/imports.md';

  /** @type {string} The path of the directory which the index stands for. */
  static #SOURCE_DIR = 'src/flan-system';

  /**
   * Gets the pages which the reference has, by what each stands for: the index,
   * for the directory of system Flan; and any other, for the module or the
   * skeleton it is made from, or for both.
   *
   * @param {Array<ReferenceNamespace>} namespaces The namespaces.
   * @returns {Map<string, string>} The path of the page which stands for each
   *   path.
   */
  static pagesOf(namespaces) {
    return new Map([
      [ReferencePages.#SOURCE_DIR, ReferencePages.#INDEX_PAGE],
      ...namespaces.flatMap((ns) => [
        ...ns.parts.map(({ sourcePath }) => /** @type {[string, string]} */ (
          [sourcePath, ReferencePages.#placeOf(ns)])),
        ...ns.classes.map((cls) => /** @type {[string, string]} */ (
          [cls.sourcePath, ReferencePages.#placeOfClass(ns, cls)]))
      ])
    ]);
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
    return `${scheme}/${name}.html`;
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
