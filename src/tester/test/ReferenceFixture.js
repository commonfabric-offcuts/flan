import { BuiltInClass } from 'flan-tester/reference/BuiltInClass.js';
import { ReferenceArg } from 'flan-tester/reference/ReferenceArg.js';
import { ReferenceClass } from 'flan-tester/reference/ReferenceClass.js';
import { ReferenceConst } from 'flan-tester/reference/ReferenceConst.js';
import { ReferenceFunction } from 'flan-tester/reference/ReferenceFunction.js';
import { ReferenceNamespace } from 'flan-tester/reference/ReferenceNamespace.js';
import { HtmlRenderer } from 'flan-tester/site/HtmlRenderer.js';
import { ReferencePages } from 'flan-tester/site/ReferencePages.js';

/** @typedef {import('flan-tester/site/SiteDoc.js').SiteDoc} SiteDoc */

/**
 * Parts of a made-up reference, for the unit tests of its pages. Each function
 * here makes something which is complete, whatever is left out, so that a test
 * states just what it is about.
 */
export class ReferenceFixture {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Makes an argument, with its name in its doc.
   *
   * @param {?string} name The name.
   * @param {string} [kind] The kind.
   * @param {?string} [type] The type.
   * @param {?string} [key] The keyword.
   * @returns {ReferenceArg} The argument.
   */
  static argOf(name, kind = 'required', type = null, key = null) {
    return new ReferenceArg(
      { name, kind, key, type, doc: name && `Doc of ${name}.` });
  }

  /**
   * Makes a class, which is final, and directly under `Any`.
   *
   * @param {string} name Its name.
   * @param {Array<ReferenceFunction>} [methods] Its methods.
   * @param {object} [facts] The facts of it which differ.
   * @param {object} [fields] The other fields which differ.
   * @returns {ReferenceClass} The class.
   */
  static classOf(name, methods = [], facts = {}, fields = {}) {
    return new ReferenceClass({
      builtIn: new BuiltInClass({
        name, superclassName: 'Any', subclassNames: [], isSealed: false,
        isExtendable: false, isConstructable: false, isInPrelude: false,
        methods: new Map(methods.map((m) => [m.name, {
          arity: m.args.length, optCount: 0, hasRest: false, keywords: [],
          hasKeywordRest: false
        }])),
        inherited: [{ className: 'Any', methodNames: ['hash', 'get class'] }],
        ...facts
      }),
      sourcePath: `src/n/${name}.flan`,
      doc:        `A ${name}. And more.`,
      construct:  null,
      methods,
      ...fields
    });
  }

  /**
   * Makes a constant.
   *
   * @param {string} name The name.
   * @param {object} [fields] The fields which differ.
   * @returns {ReferenceConst} The constant.
   */
  static constOf(name, fields = {}) {
    return new ReferenceConst({
      name, type: 'Int', isOptional: false, doc: `A ${name}. And more.`,
      ...fields
    });
  }

  /**
   * Makes a function or a method, with no arguments.
   *
   * @param {string} name The name.
   * @param {object} [fields] The fields which differ.
   * @returns {ReferenceFunction} The function.
   */
  static functionOf(name, fields = {}) {
    return new ReferenceFunction({
      name, args: [], resultType: 'Int', resultIsOptional: false,
      doc: `Doc of ${name}. And more.`, resultDoc: null, ...fields
    });
  }

  /**
   * Writes the blocks of a page as HTML, with no colors. A link to a page is
   * written as the page's path, with its anchor, or as just the anchor if it is
   * on the same page, and one to a file as `file:` and its path.
   *
   * @param {SiteDoc} doc The document.
   * @returns {string} The HTML.
   */
  static htmlOf(doc) {
    const hrefOf = (node) => {
      const anchor = node.get('anchor') ? `#${node.get('anchor')}` : '';

      if (node.has('path')) {
        return `file:${node.get('path')}${anchor}`;
      }

      return ((node.get('page') === doc.page) && (anchor !== ''))
        ? anchor
        : `${node.get('page')}${anchor}`;
    };

    return new HtmlRenderer(hrefOf, () => null).render(doc.blocks);
  }

  /**
   * Makes a namespace, `core:n` by default.
   *
   * @param {object} [fields] The fields which differ.
   * @returns {ReferenceNamespace} The namespace.
   */
  static namespaceOf(fields = {}) {
    return new ReferenceNamespace({
      scheme: 'core', name: 'n', sourcePath: 'src/n.flan',
      doc: 'A namespace. And more.', exports: [], isSkeleton: false, ...fields
    });
  }

  /**
   * Renders the pages of a reference, in a project where the manual's page on
   * imports is the page `imports.html`.
   *
   * @param {Array<ReferenceNamespace>} namespaces The namespaces.
   * @returns {{ problems: Array<string>, docAt: (page: string) => SiteDoc,
   *   htmlAt: (page: string) => string }} The problems found, and functions
   *   which get a page, as a document and as HTML, by its path in
   *   `reference/`.
   */
  static render(namespaces) {
    const paths = new Map([
      ['docs/manual/runtime/imports.md', 'imports.html'],
      ...ReferencePages.pagesOf(namespaces)
    ]);
    const pages =
      new ReferencePages(namespaces, (path) => paths.get(path) ?? null);
    const docs  = new Map(pages.render().map((doc) => [doc.page, doc]));

    const docAt = (page) =>
      /** @type {SiteDoc} */ (docs.get(`reference/${page}`));

    return {
      problems: pages.problems,
      docAt,
      htmlAt:   (page) => ReferenceFixture.htmlOf(docAt(page))
    };
  }

  static {
    Object.freeze(this);
  }
}
