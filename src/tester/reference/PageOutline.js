import { HeadingAnchors } from '../lint/HeadingAnchors.js';
import { MethodName } from './MethodName.js';
import { NameOrder } from './NameOrder.js';
import { ReferenceFunction } from './ReferenceFunction.js';

/** @typedef {import('./ReferenceClass.js').ReferenceClass} ReferenceClass */
/** @typedef {import('./ReferenceConst.js').ReferenceConst} ReferenceConst */
/**
 * @typedef {import('./ReferenceNamespace.js').ReferenceNamespace}
 *   ReferenceNamespace
 */
/**
 * @typedef {{ item: ReferenceConst|ReferenceFunction,
 *   part: ReferenceClass|ReferenceNamespace, anchor: string }} TypeOutlineEntry
 *   An entry: what it documents, what that is declared in, and its anchor.
 */
/**
 * @typedef {{ anchor: string, entries: ReadonlyArray<TypeOutlineEntry> }}
 *   TypeOutlineSection A section: its anchor, and its entries, in order.
 */

/**
 * The outline of one page of the reference, that of a namespace or of a class:
 * its sections, in order, and the entries in them, each with the anchor which a
 * link to it has. What is under each heading is the page's. Runtime-neutral.
 */
export class PageOutline {
  /** @type {string} The anchor of the title. */
  #title;

  /** @type {ReadonlyMap<string, TypeOutlineSection>} The sections, by name. */
  #sections;

  /** @type {ReadonlyArray<string>} The paths of the files it is made from. */
  #sourcePaths;

  /**
   * Constructs an instance.
   *
   * @param {string} title The text of the title.
   * @param {Array<{ name: string, entries?: Array<{ text: string,
   *   item: ReferenceConst|ReferenceFunction,
   *   part: ReferenceClass|ReferenceNamespace }> }>} sections The sections
   *   which it has, in order: the name, which is the heading; and the entries
   *   (by default none), each with the text of its heading.
   * @param {Array<string>} sourcePaths The paths of the files it is made from.
   */
  constructor(title, sections, sourcePaths) {
    // An anchor depends on the headings before it, so they are added in order.
    const anchors = new HeadingAnchors();

    this.#title       = anchors.add(title);
    this.#sections    = new Map(sections.map(({ name, entries = [] }) => [
      name,
      {
        anchor:  anchors.add(name),
        entries: entries.map(({ text, item, part }) =>
          ({ item, part, anchor: anchors.add(text) }))
      }
    ]));
    this.#sourcePaths = Object.freeze([...sourcePaths]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {Array<TypeOutlineEntry>} All of the entries, in order. */
  get entries() {
    return [...this.#sections.values()].flatMap(({ entries }) => entries);
  }

  /** @returns {ReadonlyArray<string>} The paths of its files. */
  get sourcePaths() {
    return this.#sourcePaths;
  }

  /** @returns {string} The anchor of the title. */
  get title() {
    return this.#title;
  }

  /**
   * Gets the anchors which a link to one of the page's files can have: those of
   * the title and the sections, and of the entries of what the file declares.
   *
   * @param {string} sourcePath The path of the file.
   * @returns {Set<string>} The anchors.
   */
  anchorsOf(sourcePath) {
    return new Set([
      this.#title,
      ...[...this.#sections.values()].map(({ anchor }) => anchor),
      ...this.entries
        .filter(({ part }) => part.sourcePath === sourcePath)
        .map(({ anchor }) => anchor)
    ]);
  }

  /**
   * Gets a section.
   *
   * @param {string} name Its name.
   * @returns {?TypeOutlineSection} The section, or `null` if the page has none
   *   of the name.
   */
  section(name) {
    return this.#sections.get(name) ?? null;
  }

  //
  // Static members
  //

  /**
   * Makes the outline of every page but the index.
   *
   * @param {Array<ReferenceNamespace>} namespaces The namespaces.
   * @returns {Array<PageOutline>} The outlines.
   */
  static allOf(namespaces) {
    return namespaces.flatMap((namespace) => [
      PageOutline.ofNamespace(namespace),
      ...namespace.classes.map((cls) => PageOutline.ofClass(cls))
    ]);
  }

  /**
   * Makes the outline of a class's page: the constructor, if there is one; the
   * methods which operators call, in the order of the operators' names in
   * words; and the other methods, the getters among them, in the order of their
   * names.
   *
   * @param {ReferenceClass} cls The class.
   * @returns {PageOutline} The outline.
   */
  static ofClass(cls) {
    const methods   = cls.methods
      .map((item) => ({ name: MethodName.of(item), item }))
      .sort((a, b) => MethodName.compare(a.name, b.name));
    const sectionOf = (heading, wantOperators) => {
      const entries = methods
        .filter(({ name }) => name.isOperator === wantOperators)
        .map(({ name, item }) => ({
          text: name.headingParts.map(({ text }) => text).join(''),
          part: cls,
          item
        }));

      return (entries.length === 0) ? [] : [{ name: heading, entries }];
    };

    return new PageOutline(cls.name, [
      { name: 'Summary' },
      ...((cls.construct === null) ? [] : [{ name: 'Constructor' }]),
      ...sectionOf('Operators', true),
      ...sectionOf('Methods', false)
    ], [cls.sourcePath]);
  }

  /**
   * Makes the outline of a namespace's page: the constants before the
   * functions, and each of the two in the order of `NameOrder`.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {PageOutline} The outline.
   */
  static ofNamespace({ source, parts, classes }) {
    const all       = NameOrder.sorted(parts.flatMap((part) =>
      part.exports.map((item) => ({ name: item.name, item, part }))));
    const sectionOf = (heading, wantFunctions) => {
      const entries = all
        .filter(({ item }) =>
          (item instanceof ReferenceFunction) === wantFunctions)
        .map(({ name, item, part }) =>
          ({ text: wantFunctions ? `${name}()` : name, item, part }));

      return (entries.length === 0) ? [] : [{ name: heading, entries }];
    };

    return new PageOutline(source, [
      ...((all.length === 0) ? [] : [{ name: 'Summary' }]),
      ...((classes.length === 0) ? [] : [{ name: 'Classes' }]),
      ...sectionOf('Constants', false),
      ...sectionOf('Functions', true)
    ], parts.map(({ sourcePath }) => sourcePath));
  }

  static {
    Object.freeze(this);
  }
}
