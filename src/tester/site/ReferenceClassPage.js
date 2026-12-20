import { HeadingAnchors } from '../lint/HeadingAnchors.js';
import { MethodName } from '../reference/MethodName.js';
import { SignatureText } from '../reference/SignatureText.js';
import { DocNode } from './DocNode.js';
import { NodeUtil } from './NodeUtil.js';
import { ReferenceEntry } from './ReferenceEntry.js';
import { SiteDoc } from './SiteDoc.js';

/**
 * @typedef {import('../reference/BuiltInClass.js').TypeInherited} TypeInherited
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
 * The page of one built-in class, whose whole layout is here. It has, in order:
 * how a program names the class, and what it extends, what extends it, and what
 * makes an instance of it; the class's doc; a summary of its methods, with the
 * names of the ones it inherits; its constructor, if it has one; the methods
 * which operators call, in the order of the operators' names in words; and its
 * other methods, the getters among them, in the order of their names.
 * Runtime-neutral.
 */
export class ReferenceClassPage {
  /** @type {ReferenceClass} The class. */
  #cls;

  /** @type {TypeClassContext} Where it is. */
  #context;

  /** @type {HeadingAnchors} The anchors of the page's headings so far. */
  #anchors = new HeadingAnchors();

  /**
   * Constructs an instance.
   *
   * @param {ReferenceClass} cls The class.
   * @param {TypeClassContext} context Where it is.
   */
  constructor(cls, context) {
    this.#cls     = cls;
    this.#context = context;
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
    const title   = this.#heading(1, NodeUtil.code(name));
    const summary = this.#heading(2, 'Summary');

    // The anchors are made in the order in which the headings are on the page.
    const constructor = (construct === null)
      ? []
      : [
        this.#heading(2, 'Constructor'),
        ...ReferenceEntry.ofFunction(construct, (text) => this.#docOf(text),
          SignatureText.signatureOf(construct, `new ${name}`))
      ];

    const methods   = ReferenceClassPage.#methodsOf(this.#cls);
    const operators = this.#section('Operators',
      methods.filter((method) => method.name.isOperator));
    const others    = this.#section('Methods',
      methods.filter((method) => !method.name.isOperator));

    return new SiteDoc(
      ReferenceClassPage.placeOf(this.#context.sourcePage, name), [sourcePath],
      [
        title,
        ...this.#naming(),
        this.#facts(),
        NodeUtil.paragraph(
          'Source: built in, and declared for these docs by a ',
          NodeUtil.linkToFile(sourcePath, 'skeleton')),
        ...this.#docOf(doc).blocks,
        summary,
        ...this.#summary([...operators.entries, ...others.entries]),
        ...constructor,
        ...operators.blocks,
        ...others.blocks
      ]);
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
   * Makes the page's next heading.
   *
   * @param {number} level Its level.
   * @param {...TypeInline} parts What it holds.
   * @returns {DocNode} The heading.
   */
  #heading(level, ...parts) {
    return NodeUtil.heading(level,
      this.#anchors.add(ReferenceClassPage.#textOf(parts)), ...parts);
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
    const links  = ReferenceClassPage.#anchorsOf(over)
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
        'A class of ', sourceLink,
        '. Every program has it without an import, from the ',
        preludeLink('universal prelude'), '.')]
      : [
        NodeUtil.codeBlock('flan', 'flan', `import { ${name} } from ${source}`),
        NodeUtil.paragraph('A class of ', sourceLink, '.')
      ];
  }

  /**
   * Makes a section of entries, adding its headings to the page's.
   *
   * @param {string} heading Its heading.
   * @param {Array<{ name: MethodName, item: ReferenceFunction }>} methods The
   *   methods which it has, in order.
   * @returns {{ entries: Array<TypeMethodEntry>, blocks: Array<DocNode> }} Its
   *   entries, for the summary, and its blocks; none, for no methods.
   */
  #section(heading, methods) {
    if (methods.length === 0) {
      return { entries: [], blocks: [] };
    }

    const entries = [];
    const blocks  = [this.#heading(2, heading)];

    for (const { name, item } of methods) {
      const entryHeading =
        this.#heading(3, ...ReferenceClassPage.#headingOf(name));

      entries.push({ name, item, anchor: entryHeading.get('anchor') });
      blocks.push(entryHeading, ...(name.isGetter
        ? ReferenceEntry.ofValue(this.#docOf(item.doc), SignatureText.typed(
          name.called, item.resultType, item.resultIsOptional))
        : ReferenceEntry.ofFunction(item, (text) => this.#docOf(text),
          SignatureText.signatureOf(item, name.called))));
    }

    return { entries, blocks };
  }

  /**
   * Makes the summary: each method, with the first sentence of its doc, and
   * then the names of those it inherits.
   *
   * @param {Array<TypeMethodEntry>} entries The entries of its methods.
   * @returns {Array<DocNode>} The blocks.
   */
  #summary(entries) {
    const page  = ReferenceClassPage.placeOf(
      this.#context.sourcePage, this.#cls.name);
    const items = entries.map(({ name, item, anchor }) => {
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
   * Makes the list of the methods which a class itself defines, each a link to
   * its entry, for another page.
   *
   * @param {ReferenceClass} cls The class.
   * @param {string} page The path of the class's page.
   * @returns {Array<DocNode>} The blocks, none if it defines no methods.
   */
  static methodList(cls, page) {
    const links = ReferenceClassPage.#anchorsOf(cls)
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
   * Gets the entries of a class's methods on its own page.
   *
   * @param {ReferenceClass} cls The class.
   * @returns {Array<TypeMethodEntry>} The entries, in the page's order.
   */
  static #anchorsOf(cls) {
    // The entries' headings are unlike the sections', so an entry's anchor
    // is the same whatever is before it.
    const anchors = new HeadingAnchors();

    return ReferenceClassPage.#methodsOf(cls).map(({ name, item }) => ({
      name, item,
      anchor: anchors.add(
        ReferenceClassPage.#textOf(ReferenceClassPage.#headingOf(name)))
    }));
  }

  /**
   * Makes what the heading of a method's entry holds: the method's name as it
   * is called; or for one which an operator calls, the operator's name in
   * words, and then its uses.
   *
   * @param {MethodName} name The method's name.
   * @returns {Array<TypeInline>} The parts.
   */
  static #headingOf({ words, uses, hasMoreUses }) {
    const codes = uses.map((use) => NodeUtil.code(use));

    if (words === null) {
      return codes;
    }

    const isOne = (uses.length === 1) && !hasMoreUses;

    return [
      `${words} operator${isOne ? '' : 's'} `,
      ...NodeUtil.joined(codes, hasMoreUses ? ', ' : ' and '),
      ...(hasMoreUses ? [', and the like'] : [])
    ];
  }

  /**
   * Gets a class's methods with their names, in the page's order.
   *
   * @param {ReferenceClass} cls The class.
   * @returns {Array<{ name: MethodName, item: ReferenceFunction }>} The
   *   methods.
   */
  static #methodsOf(cls) {
    return cls.methods
      .map((item) => ({ name: MethodName.of(item), item }))
      .sort((a, b) => MethodName.compare(a.name, b.name));
  }

  /**
   * Gets the text of a run of inline nodes.
   *
   * @param {Array<TypeInline>} parts The nodes.
   * @returns {string} The text.
   */
  static #textOf(parts) {
    return NodeUtil.inlines(parts).map((node) => node.plainText).join('');
  }

  static {
    Object.freeze(this);
  }
}
