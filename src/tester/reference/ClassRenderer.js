import { DocText } from './DocText.js';
import { LayoutUtil } from './LayoutUtil.js';
import { MarkdownFiller } from './MarkdownFiller.js';
import { MethodName } from './MethodName.js';
import { PageAnchors } from './PageAnchors.js';
import { PageLinks } from './PageLinks.js';

/** @typedef {import('./BuiltInClass.js').TypeInherited} TypeInherited */
/** @typedef {import('./ReferenceClass.js').ReferenceClass} ReferenceClass */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */
/**
 * @typedef {{ name: MethodName, item: ReferenceFunction, anchor: string,
 *   heading: string }} TypeMethodEntry
 * A method, as a class's page has it: its name, what documents it, and its
 * entry's heading and anchor.
 */

/**
 * The rendering of one built-in class's page, whose whole layout is here. It
 * has, in order: how a program names the class, and what it extends, what
 * extends it, and what makes an instance of it; the class's doc; a summary of
 * its methods, with the names of the ones it inherits; its constructor, if it
 * has one; the methods which operators call, in the order of the operators'
 * names in words; and its other methods, the getters among them, in the order
 * of their names. Runtime-neutral.
 */
export class ClassRenderer {
  /** @type {ReferenceClass} The class. */
  #cls;

  /** @type {string} The source which has it, such as `core:base`. */
  #source;

  /** @type {string} The path of that source's page. */
  #sourcePage;

  /** @type {ReadonlyMap<string, ReferenceClass>} The source's classes. */
  #classes;

  /** @type {(text: string) => string} Function which rewrites doc links. */
  #linked;

  /** @type {PageAnchors} The anchors of the page's headings so far. */
  #anchors = new PageAnchors();

  /**
   * Constructs an instance.
   *
   * @param {ReferenceClass} cls The class.
   * @param {{ source: string, sourcePage: string,
   *   classes: ReadonlyMap<string, ReferenceClass>,
   *   links: PageLinks }} context Where it is: the source and the path of the
   *   source's page, the source's classes, by name, and the links from the
   *   docs' text.
   */
  constructor(cls, { source, sourcePage, classes, links }) {
    this.#cls        = cls;
    this.#source     = source;
    this.#sourcePage = sourcePage;
    this.#classes    = classes;
    this.#linked     = (text) => links.rewrite(
      text, cls.sourcePath, ClassRenderer.pathOf(sourcePage, cls.name));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Renders the page.
   *
   * @returns {string} Its text.
   */
  render() {
    const { name, sourcePath, doc, construct } = this.#cls;
    const title = `\`${name}\``;
    const lines = [
      LayoutUtil.marker(`\`${sourcePath}\``),
      '', title, '='.repeat(title.length),
      '', ...this.#naming(),
      '', ...this.#facts(),
      '',
      'Source: built in, and declared for these docs by a '
        + `[skeleton](${this.#linkTo(sourcePath)})`,
      '', ...MarkdownFiller.fill(this.#linked(doc))
    ];

    this.#anchors.add(title);
    this.#anchors.add('Summary');

    if (construct !== null) {
      this.#anchors.add('Constructor');
    }

    const all       = ClassRenderer.#namesOf(this.#cls);
    const operators = this.#entriesOf('Operators',
      all.filter(({ name: n }) => n.isOperator));
    const others    = this.#entriesOf('Methods',
      all.filter(({ name: n }) => !n.isOperator));

    lines.push(...this.#summary([...operators, ...others]));

    if (construct !== null) {
      lines.push('', '## Constructor',
        ...LayoutUtil.functionEntry(construct, this.#linked,
          LayoutUtil.signatureOf(construct, `new ${name}`)));
    }

    lines.push(
      ...this.#section('Operators', operators),
      ...this.#section('Methods', others));

    return LayoutUtil.textOf(lines);
  }

  /**
   * Writes the name of a class, as a link to its page.
   *
   * @param {string} name The name.
   * @param {string} [anchor] The anchor to link to, with its `#`; by default,
   *   none.
   * @param {string} [text] The text, by default the name.
   * @returns {string} The Markdown.
   */
  #classLink(name, anchor = '', text = name) {
    const path = ClassRenderer.pathOf(this.#sourcePage, name);

    return `[${LayoutUtil.codeSpan(text)}](${this.#linkTo(path)}${anchor})`;
  }

  /**
   * Makes the entries of a section, in order, adding its headings to the
   * page's.
   *
   * @param {string} heading The section's heading.
   * @param {Array<{ name: MethodName, item: ReferenceFunction }>} methods The
   *   methods, in order.
   * @returns {Array<TypeMethodEntry>} The entries.
   */
  #entriesOf(heading, methods) {
    if (methods.length !== 0) {
      this.#anchors.add(heading);
    }

    return methods.map(({ name, item }) => ({
      name, item, heading: name.heading, anchor: this.#anchors.add(name.heading)
    }));
  }

  /**
   * Writes the list of the class's facts: its superclass, its subclasses, and
   * what `new` does.
   *
   * @returns {Array<string>} The lines.
   */
  #facts() {
    const { builtIn, construct, name } = this.#cls;
    const { isFinal, isSealed, subclassNames, superclassName } = builtIn;
    const subclasses =
      subclassNames.map((sub) => this.#classLink(sub)).join(', ');
    const items      = [];

    items.push(`* **Superclass:** ${(superclassName === null)
      ? 'None. Every class is under this one.'
      : this.#classLink(superclassName)}`);

    if (isFinal) {
      items.push('* **Subclasses:** None. It is `final`.');
    } else {
      items.push(`* **Subclasses:** ${subclasses}. ${isSealed
        ? 'It is sealed: no class which a program defines can extend it.'
        : 'A class which a program defines can extend it.'}`);
    }

    items.push(`* **Constructor:** ${(construct === null)
      ? `None. A use of \`new ${name}()\` is an error.`
      : `[\`new ${name}${LayoutUtil.briefArgsOf(construct)}\`](#constructor)`}`);

    return items.flatMap((item) => MarkdownFiller.fill(item));
  }

  /**
   * Writes the names of the methods which the class inherits from one class,
   * each a link to its entry.
   *
   * @param {TypeInherited} inherited The methods.
   * @returns {Array<string>} The lines.
   */
  #inherited({ className, methodNames }) {
    const over   = /** @type {ReferenceClass} */ (this.#classes.get(className));
    const wanted = new Set(methodNames);
    const listed = ClassRenderer.#anchorsOf(over)
      .filter(({ key }) => wanted.has(key))
      .map(({ name, anchor }) =>
        this.#classLink(className, `#${anchor}`, name.uses[0]));

    return MarkdownFiller.fill(
      `**Inherited from ${this.#classLink(className)}:** ${listed.join(', ')}`);
  }

  /**
   * Makes the link from the page to a file.
   *
   * @param {string} path The file's path, relative to the project directory.
   * @returns {string} The link.
   */
  #linkTo(path) {
    return PageLinks.relative(
      ClassRenderer.pathOf(this.#sourcePage, this.#cls.name), path);
  }

  /**
   * Writes how a program names the class: the import it writes, or that it
   * needs none.
   *
   * @returns {Array<string>} The lines.
   */
  #naming() {
    const { name, builtIn } = this.#cls;
    const sourceLink =
      `[\`${this.#source}\`](${this.#linkTo(this.#sourcePage)})`;

    return builtIn.isInPrelude
      ? MarkdownFiller.fill(`A class of ${sourceLink}. Every program has it `
        + 'without an import, from the [universal prelude]('
        + `${this.#linkTo(ClassRenderer.#PRELUDE_PATH)}).`)
      : [
        '```scala', `import { ${name} } from ${this.#source}`, '```', '',
        `A class of ${sourceLink}.`
      ];
  }

  /**
   * Renders a section of entries.
   *
   * @param {string} heading Its heading.
   * @param {Array<TypeMethodEntry>} entries Its entries, in order.
   * @returns {Array<string>} The lines, none if it has no entries.
   */
  #section(heading, entries) {
    if (entries.length === 0) {
      return [];
    }

    return [
      '', `## ${heading}`,
      ...entries.flatMap(({ name, item, heading: entryHeading }) => [
        '', `### ${entryHeading}`,
        ...(name.isGetter
          ? LayoutUtil.valueEntry(item.doc, LayoutUtil.typed(
            name.called, item.resultType, item.resultIsOptional), this.#linked)
          : LayoutUtil.functionEntry(
            item, this.#linked, LayoutUtil.signatureOf(item, name.called)))
      ])
    ];
  }

  /**
   * Renders the summary: each method, with the first sentence of its doc, and
   * then the names of those it inherits.
   *
   * @param {Array<TypeMethodEntry>} entries The entries of its methods.
   * @returns {Array<string>} The lines.
   */
  #summary(entries) {
    const lines = ['', '## Summary'];

    if (entries.length !== 0) {
      lines.push('');
    }

    for (const { name, item, anchor } of entries) {
      const brief    = (name.isOperator || name.isGetter)
        ? name.uses.map((use) => `\`${use}\``).join(', ')
        : `\`${name.called}${LayoutUtil.briefArgsOf(item)}\``;
      const sentence = new DocText(this.#linked(item.doc)).firstSentence;

      lines.push(...MarkdownFiller.fill(
        `* [${brief}](#${anchor}): ${sentence}`));
    }

    for (const inherited of this.#cls.builtIn.inherited) {
      lines.push('', ...this.#inherited(inherited));
    }

    return lines;
  }

  //
  // Static members
  //

  /** @type {string} The path of the manual's section on the prelude. */
  static #PRELUDE_PATH =
    'docs/manual/runtime/imports.md#the-universal-prelude';

  /**
   * Writes the list of the methods which a class itself defines, each a link to
   * its entry, for another page.
   *
   * @param {ReferenceClass} cls The class.
   * @param {string} page The link from the other page to the class's.
   * @returns {Array<string>} The lines, none if it defines no methods.
   */
  static methodList(cls, page) {
    const links = ClassRenderer.#anchorsOf(cls).flatMap(({ name, anchor }) =>
      name.uses.map((use) =>
        `[${LayoutUtil.codeSpan(use)}](${page}#${anchor})`));

    return (links.length === 0)
      ? []
      : MarkdownFiller.fill(`**Methods of [${LayoutUtil.codeSpan(cls.name)}](${
        page}):** ${links.join(', ')}`);
  }

  /**
   * Gets the path of a class's page: in a directory beside its source's page,
   * of the same name.
   *
   * @param {string} sourcePage The path of the source's page.
   * @param {string} name The class's name.
   * @returns {string} The path.
   */
  static pathOf(sourcePage, name) {
    return `${sourcePage.replace(/\.md$/, '')}/${name}.md`;
  }

  /**
   * Gets the anchors of a class's methods on its own page.
   *
   * @param {ReferenceClass} cls The class.
   * @returns {Array<{ key: string, name: MethodName, anchor: string }>} Each
   *   method's name as Flan has it, the same as the page writes it, and its
   *   anchor, in the page's order.
   */
  static #anchorsOf(cls) {
    // The entries' headings are unlike the sections', so an entry's anchor
    // is the same whatever is before it.
    const anchors = new PageAnchors();

    return ClassRenderer.#namesOf(cls).map(({ name, item }) =>
      ({ key: item.name, name, anchor: anchors.add(name.heading) }));
  }

  /**
   * Compares two methods' names for sorting: the ones which operators call are
   * first, and either sort is in alphabetical order.
   *
   * @param {MethodName} a One name.
   * @param {MethodName} b The other.
   * @returns {number} Negative, positive, or zero, as `sort()` takes it.
   */
  static #compare(a, b) {
    return (a.isOperator === b.isOperator)
      ? LayoutUtil.compareNames(a.sortKey, b.sortKey)
      : (Number(b.isOperator) - Number(a.isOperator));
  }

  /**
   * Gets a class's methods with their names, in the page's order.
   *
   * @param {ReferenceClass} cls The class.
   * @returns {Array<{ name: MethodName, item: ReferenceFunction }>} The
   *   methods.
   */
  static #namesOf(cls) {
    const countOf = (args, kind) =>
      args.filter((arg) => arg.kind === kind).length;

    return cls.methods
      .map((item) => {
        // For some operators, how the name is written is by the arguments too.
        const { name, args } = item;
        const counts = {
          arity: countOf(args, 'required'), optCount: countOf(args, 'opt')
        };

        return {
          name: new MethodName(name, counts, args[0]?.name ?? null), item
        };
      })
      .sort((a, b) => ClassRenderer.#compare(a.name, b.name));
  }

  static {
    Object.freeze(this);
  }
}
