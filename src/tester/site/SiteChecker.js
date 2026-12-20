import { PageLinks } from '../reference/PageLinks.js';
import { HtmlUtil } from './HtmlUtil.js';

/**
 * Checks a built site, as it is: that every link in it is to something which is
 * there, anchors included, that no page has two elements of one `id`, and that
 * no page loads anything from elsewhere. Runtime-neutral.
 */
export class SiteChecker {
  /**
   * @type {ReadonlyMap<string, ?string>} The HTML of each page, or `null` for
   * any other file, by its path on the site.
   */
  #files;

  /** @type {ReadonlyMap<string, Array<string>>} The `id`s of each page. */
  #ids;

  /**
   * Constructs an instance.
   *
   * @param {Map<string, ?string>} files The HTML of each page, or `null` for
   *   any other file, by its path on the site.
   */
  constructor(files) {
    this.#files = new Map(files);
    this.#ids   = new Map([...files].map(([path, html]) => [
      path,
      SiteChecker.#attributesOf(html ?? '')
        .filter(({ name }) => name === 'id')
        .map(({ value }) => value)
    ]));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Finds what is wrong.
   *
   * @returns {Array<string>} A description of each problem.
   */
  problems() {
    const result = [];

    for (const [path, html] of this.#files) {
      const ids = this.#ids.get(path) ?? [];

      for (const id of ids.filter((each, i) => ids.indexOf(each) !== i)) {
        result.push(`${path}: Two elements with the \`id\` \`${id}\`.`);
      }

      for (const { tag, name, value } of SiteChecker.#attributesOf(html ?? '')) {
        const problem = ((name === 'href') || (name === 'src'))
          ? this.#problemOf(path, tag, value)
          : null;

        if (problem !== null) {
          result.push(`${path}: \`${value}\`: ${problem}`);
        }
      }
    }

    return result;
  }

  /**
   * Finds what is wrong with one link.
   *
   * @param {string} from The path of the page it is on.
   * @param {string} tag The name of the element it is of.
   * @param {string} link The link.
   * @returns {?string} A description of the problem, or `null` for none.
   */
  #problemOf(from, tag, link) {
    if (link === 'data:,') {
      return null;
    } else if (/^[a-z][a-z0-9+.-]*:|^\//i.test(link)) {
      return ((tag === 'a') && /^https?:/.test(link))
        ? null
        : 'neither relative nor a link to a page elsewhere';
    }

    const [linked, anchor] = link.split('#').map(decodeURIComponent);
    const path             =
      (linked === '') ? from : PageLinks.resolve(from, linked);

    if (!this.#files.has(path)) {
      return 'no such file on the site';
    }

    return ((anchor === undefined) || this.#ids.get(path)?.includes(anchor))
      ? null
      : 'no such anchor on that page';
  }

  //
  // Static members
  //

  /**
   * Finds the attributes of a page's elements. A `<` is never text, since it is
   * escaped there.
   *
   * @param {string} html The HTML.
   * @returns {Array<{ tag: string, name: string, value: string }>} The
   *   attributes which have values, each with the name of its element.
   */
  static #attributesOf(html) {
    return [...html.matchAll(/<([a-z][a-z0-9]*)((?:\s[^>]*)?)>/g)]
      .flatMap(([, tag, rest]) => [...rest.matchAll(/\s([a-z-]+)="([^"]*)"/g)]
        .map(([, name, value]) =>
          ({ tag, name, value: HtmlUtil.unescape(value) })));
  }

  static {
    Object.freeze(this);
  }
}
