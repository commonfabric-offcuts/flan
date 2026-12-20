import { DocText } from './DocText.js';
import { MarkdownFiller } from './MarkdownFiller.js';
import { RecordFields } from './RecordFields.js';

/** @typedef {import('./ReferenceArg.js').ReferenceArg} ReferenceArg */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/**
 * The parts of the layout which the reference's pages share, whatever each is
 * of. The notation of the signatures and the types is the docs' (see "Form" in
 * `docs/development/documentation-guidelines.md`). Runtime-neutral.
 */
export class LayoutUtil {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Writes an argument as a signature does.
   *
   * @param {ReferenceArg} arg The argument.
   * @param {?string} [type] The type to give it: by default, its own; or
   *   `null` for none.
   * @returns {string} The text.
   */
  static argOf(arg, type = arg.type) {
    const written = LayoutUtil.typed(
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
   * Writes a function's arguments as a summary has them, with no types. A
   * keyword argument whose name is its keyword is in the shorthand for that,
   * `:name`.
   *
   * @param {ReferenceFunction} item The function.
   * @returns {string} The arguments, in their parentheses.
   */
  static briefArgsOf(item) {
    const args = item.args.map((arg) => {
      const { name, key, isOptional } = arg;

      return ((key !== null) && (key === name))
        ? `:${LayoutUtil.typed(name, null, isOptional)}`
        : LayoutUtil.argOf(arg, null);
    });

    return `(${args.join(', ')})`;
  }

  /**
   * Writes text as a code span.
   *
   * @param {string} text The text.
   * @returns {string} The code span.
   */
  static codeSpan(text) {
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
  static compareNames(a, b) {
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
  static examplesOf(examples) {
    return (examples === '')
      ? []
      : ['', '**Example:**', '', ...examples.split('\n')];
  }

  /**
   * Renders the entry of one function: its signature, its description, its
   * arguments, its result, and then the examples, which are the fenced blocks
   * its doc comment's description ends with.
   *
   * @param {ReferenceFunction} item The function.
   * @param {(text: string) => string} linked Function which rewrites a doc's
   *   links for the page.
   * @param {Array<string>} [signature] The signature's lines, by default a
   *   function's.
   * @returns {Array<string>} The lines after the entry's heading.
   */
  static functionEntry(item, linked, signature = LayoutUtil.signatureOf(item)) {
    const { description, examples } = new DocText(linked(item.doc)).parts;
    const named = item.args.filter((arg) => arg.name !== null);
    const lines = [
      '', '```', ...signature, '```',
      '', ...MarkdownFiller.fill(description)
    ];

    if (named.length !== 0) {
      lines.push('', '**Arguments:**', '');

      for (const arg of named) {
        const written = LayoutUtil.argOf(arg);
        const code    = LayoutUtil.codeSpan(written);
        const start   = `* ${code}${arg.isOptional ? ' (optional)' : ''}: `;

        // Each later line of the doc is in the argument's item too, so that a
        // list in it is nested in the item.
        const doc = linked(arg.doc ?? '').replace(/\n(?!\n)/g, '\n  ');

        lines.push(...MarkdownFiller.fill(start + doc));
      }
    }

    if (item.resultDoc !== null) {
      const type  = (item.resultType === null)
        ? null
        : `${item.resultIsOptional ? '?' : ''}${item.resultType}`;
      const start = (type === null)
        ? '**Returns:** '
        : `**Returns** ${LayoutUtil.codeSpan(type)}: `;

      lines.push('', ...MarkdownFiller.fill(start + linked(item.resultDoc)));
    }

    return [...lines, ...LayoutUtil.examplesOf(examples)];
  }

  /**
   * Writes names as a list in a sentence, each as code.
   *
   * @param {ReadonlyArray<string>} names The names, at least one.
   * @returns {string} The list.
   */
  static listOf(names) {
    const spans = names.map((name) => LayoutUtil.codeSpan(name));

    return (spans.length <= 2)
      ? spans.join(' and ')
      : `${spans.slice(0, -1).join(', ')}, and ${spans.at(-1)}`;
  }

  /**
   * Makes the line at a file's top, which says that it is generated.
   *
   * @param {string} from What it is generated from.
   * @returns {string} The line.
   */
  static marker(from) {
    return '<!-- Generated by `src/tester/reference/generate-reference.js` from '
      + `${from}; do not edit. -->`;
  }

  /**
   * Writes a function's signature: on one line if it fits, and otherwise with
   * an argument on each.
   *
   * @param {ReferenceFunction} item The function.
   * @param {string} [name] The name to write, by default the function's.
   * @returns {Array<string>} The lines.
   */
  static signatureOf(item, name = item.name) {
    const { args, resultType, resultIsOptional } = item;
    const written = args.map((arg) => LayoutUtil.argOf(arg));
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
   * Makes a file's text from its lines.
   *
   * @param {Array<string>} lines The lines.
   * @returns {string} The text.
   */
  static textOf(lines) {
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
  static typed(name, type, isOptional) {
    const opt = isOptional ? '?' : '';

    return (type === null) ? `${name}${opt}` : `${name} :: ${opt}${type}`;
  }

  /**
   * Renders the entry of a value, a constant or what a getter gives: its
   * signature, its description, the fields its doc lists, if it is a record,
   * any other facts of it, and then the examples.
   *
   * @param {string} doc Its doc.
   * @param {?string} signature Its signature, or `null` for none.
   * @param {(text: string) => string} linked Function which rewrites a doc's
   *   links for the page.
   * @param {Array<string>} [facts] The lines of the other facts, by default
   *   none.
   * @returns {Array<string>} The lines after the entry's heading.
   */
  static valueEntry(doc, signature, linked, facts = []) {
    const parts = new DocText(linked(doc)).parts;
    const { description, list } = new RecordFields(parts.description);

    return [
      ...((signature === null) ? [] : ['', '```', signature, '```']),
      '', ...MarkdownFiller.fill(description),
      ...((list === '')
        ? []
        : ['', '**Fields:**', '', ...MarkdownFiller.fill(list)]),
      ...facts,
      ...LayoutUtil.examplesOf(parts.examples)
    ];
  }

  static {
    Object.freeze(this);
  }
}
