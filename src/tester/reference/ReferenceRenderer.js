import { MarkdownDoc } from '../lint/MarkdownDoc.js';
import { DocText } from './DocText.js';
import { MarkdownFiller } from './MarkdownFiller.js';
import { PageLinks } from './PageLinks.js';
import { RecordFields } from './RecordFields.js';
import { ReferenceConst } from './ReferenceConst.js';
import { ReferenceFunction } from './ReferenceFunction.js';

/** @typedef {import('./ReferenceArg.js').ReferenceArg} ReferenceArg */
/**
 * @typedef {import('./ReferenceNamespace.js').ReferenceNamespace}
 *   ReferenceNamespace
 */
/** @typedef {ReferenceConst|ReferenceFunction} ReferenceExport */

/**
 * The rendering of the reference's model as Markdown: a page for each
 * namespace, and the index of them. Everything about the layout is here, and
 * nothing here depends on how the model was made. Runtime-neutral: the result
 * is the pages' texts, by path.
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
    this.#links             = new PageLinks(new Map(namespaces.flatMap(
      (ns) => ns.parts.map(({ sourcePath }) =>
        /** @type {[string, string]} */ (
          [sourcePath, ReferenceRenderer.#pathOf(ns)])))));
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
      ...this.#namespaces.map((ns) => /** @type {[string, string]} */ (
        [ReferenceRenderer.#pathOf(ns), this.#page(ns)]))
    ]);
  }

  /**
   * Renders the entry of one constant: its signature, its description, the
   * fields its doc lists, if it is a record, and then the examples.
   *
   * @param {ReferenceConst} item The constant.
   * @param {(text: string) => string} linked Function which rewrites a doc's
   *   links for the page.
   * @returns {Array<string>} The lines after the entry's heading.
   */
  #constEntry(item, linked) {
    const signature = (item.type === null)
      ? []
      : ['', '```', ReferenceRenderer.#typed(item.name, item.type, item.isOptional),
        '```'];
    const parts     = new DocText(linked(item.doc)).parts;
    const { description, list } = new RecordFields(parts.description);

    return [
      ...signature,
      '', ...MarkdownFiller.fill(description),
      ...((list === '')
        ? []
        : ['', '**Fields:**', '', ...MarkdownFiller.fill(list)]),
      ...ReferenceRenderer.#examplesOf(parts.examples)
    ];
  }

  /**
   * Renders the entry of one function: its signature, its description, its
   * arguments, its result, and then the examples, which are the fenced blocks
   * its doc comment's description ends with.
   *
   * @param {ReferenceFunction} item The function.
   * @param {(text: string) => string} linked Function which rewrites a doc's
   *   links for the page.
   * @returns {Array<string>} The lines after the entry's heading.
   */
  #functionEntry(item, linked) {
    const { description, examples } = new DocText(linked(item.doc)).parts;
    const named = item.args.filter((arg) => arg.name !== null);
    const lines = [
      '', '```', ...ReferenceRenderer.#signatureOf(item), '```',
      '', ...MarkdownFiller.fill(description)
    ];

    if (named.length !== 0) {
      lines.push('', '**Arguments:**', '');

      for (const arg of named) {
        const written = ReferenceRenderer.#argOf(arg);
        const code    = ReferenceRenderer.#codeSpan(written);
        const start   = `* ${code}${arg.isOptional ? ' (optional)' : ''}: `;

        lines.push(
          ...MarkdownFiller.fill(start + linked(arg.doc ?? ''), '', ''));
      }
    }

    if (item.resultDoc !== null) {
      const type  = (item.resultType === null)
        ? null
        : `${item.resultIsOptional ? '?' : ''}${item.resultType}`;
      const start = (type === null)
        ? '**Returns:** '
        : `**Returns** ${ReferenceRenderer.#codeSpan(type)}: `;

      lines.push('', ...MarkdownFiller.fill(start + linked(item.resultDoc)));
    }

    return [...lines, ...ReferenceRenderer.#examplesOf(examples)];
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
      ReferenceRenderer.#marker('the modules in `src/flan-system/`'),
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
        lines.push(`* ${ReferenceRenderer.#codeSpan(source)}`);
      }
    }

    lines.push(
      '', '## `sys:`', '',
      ...MarkdownFiller.fill(ReferenceRenderer.#internalNotice(path,
        'These namespaces are', 'any of them', 'They')),
      '', ...itemsOf('sys'));

    return ReferenceRenderer.#textOf(lines);
  }

  /**
   * Renders the index's item for one namespace: the first sentence of its
   * doc, and what its page leaves out.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @returns {Array<string>} The lines.
   */
  #indexItem(namespace) {
    const from = ReferenceRenderer.#INDEX_PATH;
    const page = ReferenceRenderer.#pathOf(namespace);
    const doc  = this.#links.rewrite(namespace.doc, namespace.sourcePath, from);
    const note = (namespace.builtInNames.length === 0)
      ? ''
      : ' Its page does not cover what is built in: '
        + `${ReferenceRenderer.#listOf(namespace.builtInNames)}.`;

    return MarkdownFiller.fill(
      `* [\`${namespace.source}\`](${PageLinks.relative(from, page)}): `
        + `${new DocText(doc).firstSentence}${note}`);
  }

  /**
   * Renders the page of one namespace: what to import, for a source which a
   * program can import from, or else the notice that it is internal; a link to
   * the module's file, as the source or as a skeleton, or to both; its doc; a
   * summary of the exports; and then an entry for each, the constants before
   * the functions, and each of the two in the order of
   * {@link ReferenceRenderer.#compareNames}.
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
    const exports  = [...pathFrom.keys()].sort(
      (a, b) => ReferenceRenderer.#compareNames(a.name, b.name));
    const title    = `\`${source}\``;
    const lines    = [
      ReferenceRenderer.#marker(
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

    // An anchor depends on the headings before its own, all of which are
    // the ones written here.
    /** @type {Map<string, number>} */
    const counts   = new Map();
    const anchorOf = (heading) => {
      const slug  = MarkdownDoc.slugOf(heading);
      const count = counts.get(slug) ?? 0;

      counts.set(slug, count + 1);
      return (count === 0) ? slug : `${slug}-${count}`;
    };
    const summary  = [];
    const entries  = [];

    anchorOf(title);
    anchorOf('Summary');

    for (const [heading, items] of sections) {
      if (items.length === 0) {
        continue;
      }

      anchorOf(heading);
      entries.push('', `## ${heading}`);

      for (const item of items) {
        const linked       = linkedOf(pathFrom.get(item));
        const isFunction   = (item instanceof ReferenceFunction);
        const entryHeading = `\`${item.name}${isFunction ? '()' : ''}\``;
        const anchor       = anchorOf(entryHeading);
        const brief        = ReferenceRenderer.#briefOf(item);
        const sentence     = new DocText(linked(item.doc)).firstSentence;

        summary.push(...MarkdownFiller.fill(
          `* [\`${brief}\`](#${anchor}): ${sentence}`));
        entries.push('', `### ${entryHeading}`, ...((item instanceof ReferenceFunction)
          ? this.#functionEntry(item, linked)
          : this.#constEntry(item, linked)));
      }
    }

    lines.push('', '## Summary', '', ...summary);

    if (namespace.builtInNames.length !== 0) {
      const note = ReferenceRenderer.#builtInNote(namespace, path);

      lines.push('', ...MarkdownFiller.fill(note));
    }

    return ReferenceRenderer.#textOf([...lines, ...entries]);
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
   * Writes an argument as a signature does.
   *
   * @param {ReferenceArg} arg The argument.
   * @param {?string} [type] The type to give it: by default, its own; or
   *   `null` for none.
   * @returns {string} The text.
   */
  static #argOf(arg, type = arg.type) {
    const written = ReferenceRenderer.#typed(
      arg.name ?? '-', type, arg.isOptional);

    switch (arg.kind) {
      case 'rest':        return `...${written}`;
      case 'keywordRest': return `...: ${written}`;
      case 'keyword':     return `${arg.key}: ${written}`;
      case 'optKeyword':  return `${arg.key}: ${written}`;
      default:            return written;
    }
  }

  /**
   * Writes an export as the summary has it: a constant's name, or a
   * function's with its arguments, with no types. A keyword argument whose
   * name is its keyword is in the shorthand for that, `:name`.
   *
   * @param {ReferenceExport} item The export.
   * @returns {string} The text.
   */
  static #briefOf(item) {
    if (item instanceof ReferenceConst) {
      return item.name;
    }

    const args = item.args.map((arg) => {
      const { name, key, isOptional } = arg;

      return ((key !== null) && (key === name))
        ? `:${ReferenceRenderer.#typed(name, null, isOptional)}`
        : ReferenceRenderer.#argOf(arg, null);
    });

    return `${item.name}(${args.join(', ')})`;
  }

  /**
   * Writes the note of a namespace's built-in members, which its page has no
   * entries for.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @param {string} path The path of its page.
   * @returns {string} The note.
   */
  static #builtInNote({ source, builtInNames }, path) {
    const isOne  = (builtInNames.length === 1);
    const listed = ReferenceRenderer.#listOf(builtInNames);
    const manual = ReferenceRenderer.#manualLink(path, 'core');

    return `**Not on this page:** \`${source}\` also has ${listed}, which `
      + `${isOne ? 'is' : 'are'} built in, not written in Flan. A program `
      + `imports ${isOne ? 'it' : 'them'} in the same way. The manual `
      + `documents ${isOne ? 'it' : 'them'}: see ${manual} there.`;
  }

  /**
   * Writes text as a code span.
   *
   * @param {string} text The text.
   * @returns {string} The code span.
   */
  static #codeSpan(text) {
    return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
  }

  /**
   * Compares two names for sorting. Case is ignored, so that `Zebra` is after
   * `apple`, except between names which differ in nothing else, of which the
   * one with the first upper-case letter is first. It goes by the characters'
   * codes, and not by any locale's rules, so the result is the same wherever
   * this runs.
   *
   * @param {string} a One name.
   * @param {string} b The other.
   * @returns {number} Negative, positive, or zero, as `sort()` takes it.
   */
  static #compareNames(a, b) {
    const [lowerA, lowerB] = [a.toLowerCase(), b.toLowerCase()];
    const [keyA, keyB]     = (lowerA === lowerB) ? [a, b] : [lowerA, lowerB];

    if (keyA === keyB) {
      return 0;
    }

    return (keyA < keyB) ? -1 : 1;
  }

  /**
   * Writes the examples of an entry, under their label.
   *
   * @param {string} examples The examples, or the empty string for none.
   * @returns {Array<string>} The lines; none, for no examples.
   */
  static #examplesOf(examples) {
    return (examples === '')
      ? []
      : ['', '**Example:**', '', ...examples.split('\n')];
  }

  /**
   * Writes the import of what a page documents: by name, if that fits on a
   * line; or else, for a namespace with many exports, of the namespace.
   *
   * @param {ReferenceNamespace} namespace The namespace.
   * @param {Array<ReferenceExport>} exports Its exports, in the page's order.
   * @returns {string} The import.
   */
  static #importOf({ name, source }, exports) {
    const names  = exports.map((item) => item.name);
    const byName = `import { ${names.join(', ')} } from ${source}`;

    return ((names.length !== 0) && (byName.length <= MarkdownFiller.WIDTH))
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
   * Writes names as a list in a sentence, each as code.
   *
   * @param {ReadonlyArray<string>} names The names, at least one.
   * @returns {string} The list.
   */
  static #listOf(names) {
    const spans = names.map((name) => ReferenceRenderer.#codeSpan(name));

    return (spans.length <= 2)
      ? spans.join(' and ')
      : `${spans.slice(0, -1).join(', ')}, and ${spans.at(-1)}`;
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
   * Makes the line at a file's top, which says that it is generated.
   *
   * @param {string} from What it is generated from.
   * @returns {string} The line.
   */
  static #marker(from) {
    return '<!-- Generated by `src/tester/reference/generate-reference.js` from '
      + `${from}; do not edit. -->`;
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
   * Writes a function's signature: on one line if it fits, and otherwise with
   * an argument on each.
   *
   * @param {ReferenceFunction} item The function.
   * @returns {Array<string>} The lines.
   */
  static #signatureOf(item) {
    const { name, args, resultType, resultIsOptional } = item;
    const written = args.map((arg) => ReferenceRenderer.#argOf(arg));
    const result  = (resultType === null)
      ? ''
      : ` :: ${resultIsOptional ? '?' : ''}${resultType}`;
    const line    = `${name}(${written.join(', ')})${result}`;

    if ((line.length <= MarkdownFiller.WIDTH) || (args.length === 0)) {
      return [line];
    }

    return [
      `${name}(`,
      ...written.map((arg, i) =>
        `  ${arg}${(i === written.length - 1) ? '' : ','}`),
      `)${result}`
    ];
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
    const listed       = ReferenceRenderer.#listOf(
      names.sort(ReferenceRenderer.#compareNames));
    const isOne        = (names.length === 1);
    const skeletonLink = PageLinks.relative(path, skeleton.sourcePath);

    return MarkdownFiller.fill(`Source: ${sourceLink}, but for ${listed}, `
      + `which ${isOne ? 'is' : 'are'} built in, and declared for these docs by `
      + `a [skeleton](${skeletonLink})`);
  }

  /**
   * Makes a file's text from its lines.
   *
   * @param {Array<string>} lines The lines.
   * @returns {string} The text.
   */
  static #textOf(lines) {
    return `${lines.join('\n')}\n`;
  }

  /**
   * Writes a name with its type, and with a `?` if it may be absent: before
   * the type, or after the name if it has none.
   *
   * @param {string} name The name.
   * @param {?string} type The type, or `null` for none.
   * @param {boolean} isOptional Whether what it names may be absent.
   * @returns {string} The text.
   */
  static #typed(name, type, isOptional) {
    const opt = isOptional ? '?' : '';

    return (type === null) ? `${name}${opt}` : `${name} :: ${opt}${type}`;
  }

  static {
    Object.freeze(this);
  }
}
