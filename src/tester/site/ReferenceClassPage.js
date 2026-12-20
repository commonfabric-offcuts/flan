import { MethodName } from '../reference/MethodName.js';
import { PageOutline } from '../reference/PageOutline.js';
import { SignatureText } from '../reference/SignatureText.js';
import { DocNode } from './DocNode.js';
import { NodeUtil } from './NodeUtil.js';
import { ReferenceEntry } from './ReferenceEntry.js';
import { SiteDoc } from './SiteDoc.js';

/**
 * @typedef {import('../reference/BuiltInClass.js').TypeInherited} TypeInherited
 */
/**
 * @typedef {import('../reference/PageOutline.js').TypeOutlineEntry}
 *   TypeOutlineEntry
 */
/**
 * @typedef {import('../reference/ReferenceClass.js').ReferenceClass}
 *   ReferenceClass
 */
/**
 * @typedef {import('../reference/ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */
/** @typedef {import('./DocComment.js').DocComment} DocComment */
/**
 * @typedef {import('./DocCommentReader.js').DocCommentReader}
 *   DocCommentReader
 */
/** @typedef {import('./NodeUtil.js').TypeInline} TypeInline */
/**
 * @typedef {{ heading: DocNode, blocks: Array<DocNode> }} TypeDocSection A
 *   section of a doc: its heading, and what it holds.
 */
/**
 * @typedef {{ name: MethodName, item: ReferenceFunction, anchor: string }}
 *   TypeMethodEntry A method, as a class's page has it: its name, what
 *   documents it, and its entry's anchor.
 */
/**
 * @typedef {{ source: string, sourcePage: string,
 *   classes: ReadonlyMap<string, ReferenceClass>, docs: DocCommentReader,
 *   preludeLink: (...parts: Array<TypeInline>) => DocNode }} TypeClassContext
 *   Where a class is: the source which has it, such as `core:base`, and the
 *   path of the source's page; the source's classes, by name; the reader of the
 *   doc comments; and a function which makes a link to what the manual has of
 *   the universal prelude.
 */

/**
 * The page of one built-in class. Its sections and their entries are as
 * `PageOutline` has them, and the rest of its layout is here. It has, in order:
 * how a program names the class, and what it extends, what extends it, and what
 * makes an instance of it; the class's doc; a summary of its methods, with the
 * names of the ones it inherits; its constructor, if it has one; and its
 * methods. Runtime-neutral.
 *
 * The doc may have sections, as that of a class which the page specifies the
 * type of does: its syntax, and what its values are. Then the page has, after
 * the doc's introduction (what is before its first heading), a list of the
 * page's sections, and the doc's sections, before the summary; but for its
 * "References", which end the page, as they end every page of the manual.
 */
export class ReferenceClassPage {
  /** @type {ReferenceClass} The class. */
  #cls;

  /** @type {TypeClassContext} Where it is. */
  #context;

  /** @type {PageOutline} The page's outline. */
  #outline;

  /**
   * Constructs an instance.
   *
   * @param {ReferenceClass} cls The class.
   * @param {TypeClassContext} context Where it is.
   */
  constructor(cls, context) {
    this.#cls     = cls;
    this.#context = context;
    this.#outline = PageOutline.ofClass(cls);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Renders the page.
   *
   * @returns {SiteDoc} The document.
   */
  render() {
    const { name, sourcePath, doc, construct } = this.#cls;
    const constructor = (construct === null)
      ? []
      : ReferenceEntry.ofFunction(construct, (text) => this.#docOf(text),
        SignatureText.signatureOf(construct, `new ${name}`));

    // The doc's sections, but for the references, which end the page, come
    // after its introduction.
    const { intro, sections } =
      ReferenceClassPage.#partsOf(this.#docOf(doc).blocks);
    const atEnd  = sections.filter(({ heading }) =>
      heading.plainText === ReferenceClassPage.#END_SECTION);
    const inBody = sections.filter((section) => !atEnd.includes(section));
    const blocksOf = (list) =>
      list.flatMap(({ heading, blocks }) => [heading, ...blocks]);

    return new SiteDoc(
      ReferenceClassPage.placeOf(this.#context.sourcePage, name), [sourcePath],
      [
        NodeUtil.heading(1, this.#outline.title, NodeUtil.code(name)),
        ...this.#naming(),
        this.#facts(),
        NodeUtil.paragraph(
          'Source: built in, and declared for these docs by a ',
          NodeUtil.linkToFile(sourcePath, 'skeleton')),
        ...intro,
        ...((sections.length === 0) ? [] : [this.#contents(inBody, atEnd)]),
        ...blocksOf(inBody),
        ...this.#section('Summary', this.#summary()),
        ...this.#section('Constructor', constructor),
        ...this.#section('Operators'),
        ...this.#section('Methods'),
        ...blocksOf(atEnd)
      ]);
  }

  /**
   * Makes the paragraph which lists the page's sections, for a page whose doc
   * has sections of its own: each a link to it, in the page's order.
   *
   * @param {Array<TypeDocSection>} inBody The doc's sections before the page's
   *   own.
   * @param {Array<TypeDocSection>} atEnd The doc's sections after them.
   * @returns {DocNode} The paragraph.
   */
  #contents(inBody, atEnd) {
    const page    = ReferenceClassPage.placeOf(
      this.#context.sourcePage, this.#cls.name);
    const docLink = ({ heading }) =>
      NodeUtil.linkToPage(page, heading.get('anchor'), ...heading.children);
    const ownLink = (name) => {
      const section = this.#outline.section(name);

      return (section === null)
        ? []
        : [NodeUtil.linkToPage(page, section.anchor, name)];
    };
    const links   = [
      ...inBody.map(docLink),
      ...['Summary', 'Constructor', 'Operators', 'Methods'].flatMap(ownLink),
      ...atEnd.map(docLink)
    ];

    return NodeUtil.paragraph(NodeUtil.strong('On this page:'), ' ',
      ...NodeUtil.joined(links));
  }

  /**
   * Makes a link to the page of one of the source's classes.
   *
   * @param {string} name The class's name.
   * @param {?string} [anchor] The anchor there; by default, none.
   * @param {string} [text] The text, by default the name.
   * @returns {DocNode} The link.
   */
  #classLink(name, anchor = null, text = name) {
    return NodeUtil.linkToPage(
      ReferenceClassPage.placeOf(this.#context.sourcePage, name), anchor,
      NodeUtil.code(text));
  }

  /**
   * Reads one of the class's docs.
   *
   * @param {string} text Its text.
   * @returns {DocComment} What it holds.
   */
  #docOf(text) {
    return this.#context.docs.read(this.#cls, text);
  }

  /**
   * Makes the list of the class's facts: its superclass, its subclasses, and
   * what `new` does.
   *
   * @returns {DocNode} The list.
   */
  #facts() {
    const { builtIn, construct, name } = this.#cls;
    const { isFinal, isSealed, subclassNames, superclassName } = builtIn;
    const subclasses =
      NodeUtil.joined(subclassNames.map((sub) => this.#classLink(sub)));

    const superclass = (superclassName === null)
      ? ['None. Every class is under this one.']
      : [this.#classLink(superclassName)];
    const under      = isFinal
      ? ['None. It is ', NodeUtil.code('final'), '.']
      : [
        ...subclasses,
        isSealed
          ? '. It is sealed: no class which a program defines can extend it.'
          : '. A class which a program defines can extend it.'
      ];
    const made       = (construct === null)
      ? ['None. A use of ', NodeUtil.code(`new ${name}()`), ' is an error.']
      : [NodeUtil.linkToPage(
        ReferenceClassPage.placeOf(this.#context.sourcePage, name),
        'constructor',
        NodeUtil.code(`new ${name}${SignatureText.briefArgsOf(construct)}`))];

    const itemOf = (label, parts) => NodeUtil.item(
      NodeUtil.paragraph(NodeUtil.strong(label), ' ', ...parts));

    return NodeUtil.list([
      itemOf('Superclass:', superclass), itemOf('Subclasses:', under),
      itemOf('Constructor:', made)
    ]);
  }

  /**
   * Makes the entry of one of the class's methods.
   *
   * @param {TypeOutlineEntry} entry The entry.
   * @returns {Array<DocNode>} The blocks.
   */
  #entry(entry) {
    const { name, item, anchor } = ReferenceClassPage.#methodOf(entry);
    const heading = name.headingParts.map(({ text, isCode }) =>
      isCode ? NodeUtil.code(text) : text);

    return [
      NodeUtil.heading(3, anchor, ...heading),
      ...(name.isGetter
        ? ReferenceEntry.ofValue(this.#docOf(item.doc), SignatureText.typed(
          name.called, item.resultType, item.resultIsOptional))
        : ReferenceEntry.ofFunction(item, (text) => this.#docOf(text),
          SignatureText.signatureOf(item, name.called)))
    ];
  }

  /**
   * Makes the paragraph of the methods which the class inherits from one class,
   * each name a link to its entry.
   *
   * @param {TypeInherited} inherited The methods.
   * @returns {DocNode} The paragraph.
   */
  #inherited({ className, methodNames }) {
    const over   = /** @type {ReferenceClass} */ (
      this.#context.classes.get(className));
    const wanted = new Set(methodNames);
    const links  = PageOutline.ofClass(over).entries
      .map((entry) => ReferenceClassPage.#methodOf(entry))
      .filter(({ item }) => wanted.has(item.name))
      .map(({ name, anchor }) =>
        this.#classLink(className, anchor, name.uses[0]));

    return NodeUtil.paragraph(
      NodeUtil.strong('Inherited from ', this.#classLink(className), ':'), ' ',
      ...NodeUtil.joined(links));
  }

  /**
   * Makes what states how a program names the class: the import it writes, or
   * that it needs none.
   *
   * @returns {Array<DocNode>} The blocks.
   */
  #naming() {
    const { source, sourcePage, preludeLink } = this.#context;
    const { name, builtIn } = this.#cls;
    const sourceLink =
      NodeUtil.linkToPage(sourcePage, null, NodeUtil.code(source));

    return builtIn.isInPrelude
      ? [NodeUtil.paragraph(
        'A class of ', sourceLink, '. Included in the ',
        preludeLink('universal prelude'), '.')]
      : [
        NodeUtil.codeBlock('flan', 'flan', `import { ${name} } from ${source}`),
        NodeUtil.paragraph('A class of ', sourceLink, '.')
      ];
  }

  /**
   * Makes a section, if the page has it.
   *
   * @param {string} name Its name.
   * @param {Array<DocNode>} [blocks] What it holds other than entries, by
   *   default nothing.
   * @returns {Array<DocNode>} Its blocks; none, if the page does not have it.
   */
  #section(name, blocks = []) {
    const section = this.#outline.section(name);

    return (section === null)
      ? []
      : [
        NodeUtil.heading(2, section.anchor, name), ...blocks,
        ...section.entries.flatMap((entry) => this.#entry(entry))
      ];
  }

  /**
   * Makes the summary: each method, with the first sentence of its doc, and
   * then the names of those it inherits.
   *
   * @returns {Array<DocNode>} The blocks.
   */
  #summary() {
    const page  = ReferenceClassPage.placeOf(
      this.#context.sourcePage, this.#cls.name);
    const items = this.#outline.entries.map((entry) => {
      const { name, item, anchor } = ReferenceClassPage.#methodOf(entry);
      const brief = (name.isOperator || name.isGetter)
        ? NodeUtil.joined(name.uses.map((use) => NodeUtil.code(use)))
        : [NodeUtil.code(`${name.called}${SignatureText.briefArgsOf(item)}`)];

      return NodeUtil.item(NodeUtil.paragraph(
        NodeUtil.linkToPage(page, anchor, ...brief), ': ',
        ...this.#docOf(item.doc).firstSentence));
    });

    return [
      ...((items.length === 0) ? [] : [NodeUtil.list(items)]),
      ...this.#cls.builtIn.inherited.map((each) => this.#inherited(each))
    ];
  }

  //
  // Static members
  //

  /**
   * @type {string} The heading of the doc's section which ends the page, after
   * the entries, as the references end every page of the manual.
   */
  static #END_SECTION = 'References';

  /**
   * Makes the list of the methods which a class itself defines, each a link to
   * its entry, for another page.
   *
   * @param {ReferenceClass} cls The class.
   * @param {string} page The path of the class's page.
   * @returns {Array<DocNode>} The blocks, none if it defines no methods.
   */
  static methodList(cls, page) {
    const links = PageOutline.ofClass(cls).entries
      .map((entry) => ReferenceClassPage.#methodOf(entry))
      .flatMap(({ name, anchor }) => name.uses.map((use) =>
        NodeUtil.linkToPage(page, anchor, NodeUtil.code(use))));
    const label = NodeUtil.strong('Methods of ',
      NodeUtil.linkToPage(page, null, NodeUtil.code(cls.name)), ':');

    return (links.length === 0)
      ? []
      : [NodeUtil.paragraph(label, ' ', ...NodeUtil.joined(links))];
  }

  /**
   * Gets the path of a class's page: in a directory beside its source's page,
   * of the same name.
   *
   * @param {string} sourcePage The path of the source's page.
   * @param {string} name The class's name.
   * @returns {string} The path.
   */
  static placeOf(sourcePage, name) {
    return `${sourcePage.replace(/\.html$/, '')}/${name}.html`;
  }

  /**
   * Divides the blocks of a doc into its introduction, which is what comes
   * before its first heading, and its sections, each of which begins with a
   * heading of level 2 and holds what comes before the next such heading.
   *
   * @param {ReadonlyArray<DocNode>} blocks The blocks.
   * @returns {{ intro: Array<DocNode>, sections: Array<TypeDocSection> }} The
   *   parts.
   */
  static #partsOf(blocks) {
    /** @type {Array<DocNode>} */
    const intro    = [];
    /** @type {Array<TypeDocSection>} */
    const sections = [];

    for (const block of blocks) {
      if ((block.type === 'heading') && (block.get('level') === 2)) {
        sections.push({ heading: block, blocks: [] });
      } else if (sections.length === 0) {
        intro.push(block);
      } else {
        sections.at(-1)?.blocks.push(block);
      }
    }

    return { intro, sections };
  }

  /**
   * Gets what the entry of a method is about.
   *
   * @param {TypeOutlineEntry} entry The entry.
   * @returns {TypeMethodEntry} The method.
   */
  static #methodOf({ item, anchor }) {
    const method = /** @type {ReferenceFunction} */ (item);

    return { name: MethodName.of(method), item: method, anchor };
  }

  static {
    Object.freeze(this);
  }
}
