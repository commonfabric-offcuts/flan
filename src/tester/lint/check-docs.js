/**
 * Checks that the manual restates code exactly where it quotes it. Usage:
 *
 *     node check-docs.js <project-dir> <unicode-data-dir>
 *
 * Today that is:
 *
 * * The two default palettes: the record texts `LIGHT_TEXT` and `DARK_TEXT`
 *   in `src/flan-js/std-tty/export/DefaultPalette.js` must appear verbatim
 *   as the fenced blocks following "The `light` palette:" and "The `dark`
 *   palette:" in `src/flan-system/core/tty.flan`.
 * * Flan's reserved words: the words of `WORDS` in
 *   `src/flan-js/flan-ast/export/ReservedWords.js` must be exactly the
 *   words in the table of the "Reserved words" section of
 *   `docs/flan/grammar.md`, in the same order.
 * * The version of Unicode: the one which the `README.md` of the directory of
 *   Unicode's data files states must be the one in "This release provides
 *   Unicode <version>" in `src/flan-system/skeletons/core/implementation.flan`,
 *   which leaves out an update of `0`.
 *
 * The code, or the data, is the single source; this check keeps the manual
 * honest when it changes.
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

import { UnicodeDataDir } from '../unicode/UnicodeDataDir.js';

/**
 * Extracts a template-literal constant's text from the palette source.
 *
 * @param {string} source The source text.
 * @param {string} name The constant name.
 * @returns {string} The literal's content.
 */
function constantText(source, name) {
  const match = new RegExp(`static ${name} = \\x60([^\\x60]*)\\x60;`).exec(source);

  if (!match) {
    throw new Error(`Constant \`${name}\` not found in the palette source.`);
  }

  return match[1];
}

/**
 * Extracts the fenced block that follows a line ending in the given lead-in,
 * whatever its info string (the manual tags its blocks for highlighting).
 *
 * @param {string} manual The manual text.
 * @param {string} leadIn The text the preceding line ends with.
 * @returns {string} The block's content, without the fences.
 */
function fencedBlockAfter(manual, leadIn) {
  const lines = manual.split('\n');
  const at    = lines.findIndex((line) => line.endsWith(leadIn));

  if ((at < 0) || (lines[at + 1] !== '') || !/^```\w*$/.test(lines[at + 2])) {
    throw new Error(`No fenced block after "${leadIn}" in the manual.`);
  }

  const end = lines.indexOf('```', at + 3);

  return lines.slice(at + 3, end).join('\n');
}

/**
 * Extracts the reserved words from their source: the quoted strings of the
 * `WORDS` array.
 *
 * @param {string} source The source text.
 * @returns {Array<string>} The words, in order.
 */
function reservedWordsInCode(source) {
  const match = /static WORDS = Object\.freeze\(\[([^\]]*)\]\);/.exec(source);

  if (!match) {
    throw new Error('`WORDS` not found in the reserved-words source.');
  }

  return [...match[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

/**
 * Extracts the reserved words from the manual: the backquoted words in the
 * table rows of the "Reserved words" section, in order.
 *
 * @param {string} manual The manual page's text.
 * @returns {Array<string>} The words, in order.
 */
function reservedWordsInDocs(manual) {
  const lines = manual.split('\n');
  const start = lines.indexOf('## Reserved words');

  if (start < 0) {
    throw new Error('No "Reserved words" section in the grammar page.');
  }

  const words = [];

  for (let i = start + 1; (i < lines.length) && !lines[i].startsWith('## '); i++) {
    const line = lines[i];

    if (!line.startsWith('| ') || line.startsWith('|---')) {
      continue;
    }

    const cells = line.split('|');
    const last  = cells[cells.length - 2] ?? '';

    words.push(...[...last.matchAll(/`([^`]*)`/g)].map((m) => m[1]));
  }

  return words;
}

/**
 * Extracts the version of Unicode which the manual states that the release
 * provides.
 *
 * @param {string} manual The manual page's text.
 * @returns {string} The version, as written.
 */
function unicodeVersionInDocs(manual) {
  const match =
    /This\s+release\s+provides\s+Unicode\s+(\d+(?:\.\d+)+)/.exec(manual);

  if (!match) {
    throw new Error('No "This release provides Unicode ..." in the manual.');
  }

  return match[1];
}

/**
 * Runs the check.
 *
 * @returns {number} The exit status.
 */
function main() {
  const [projectDir, unicodeDataDir] = argv.slice(2);

  if (!(projectDir && unicodeDataDir) || (argv.length !== 4)) {
    console.error(
      'Usage: node check-docs.js <project-dir> <unicode-data-dir>');
    return 2;
  }

  const paletteSource = readFileSync(
    `${projectDir}/src/flan-js/std-tty/export/DefaultPalette.js`, 'utf-8');
  const manual = readFileSync(
    `${projectDir}/src/flan-system/core/tty.flan`, 'utf-8');
  const checks = [
    ['LIGHT_TEXT', 'The `light` palette:'],
    ['DARK_TEXT',  'The `dark` palette:']
  ];
  let problems = 0;

  for (const [name, leadIn] of checks) {
    const code = constantText(paletteSource, name);
    const docs = fencedBlockAfter(manual, leadIn);

    if (code !== docs) {
      problems++;
      console.error(`src/flan-system/core/tty.flan: the block after "${leadIn}" differs from \`${name}\`.`);
    }
  }

  const wordsInCode = reservedWordsInCode(readFileSync(
    `${projectDir}/src/flan-js/flan-ast/export/ReservedWords.js`, 'utf-8'));
  const wordsInDocs = reservedWordsInDocs(readFileSync(
    `${projectDir}/docs/flan/grammar.md`, 'utf-8'));

  if (wordsInCode.join(' ') !== wordsInDocs.join(' ')) {
    problems++;
    console.error('docs/flan/grammar.md: the reserved-word table differs '
      + 'from `ReservedWords.WORDS`.');
    console.error(`  code: ${wordsInCode.join(' ')}`);
    console.error(`  docs: ${wordsInDocs.join(' ')}`);
  }

  const unicodeInData = UnicodeDataDir.versionIn(
    readFileSync(`${unicodeDataDir}/README.md`, 'utf-8')).replace(/\.0$/, '');
  const unicodeInDocs = unicodeVersionInDocs(readFileSync(
    `${projectDir}/src/flan-system/skeletons/core/implementation.flan`, 'utf-8'));

  if (unicodeInData !== unicodeInDocs) {
    problems++;
    console.error('src/flan-system/skeletons/core/implementation.flan: the release\'s version '
      + `of Unicode is ${unicodeInDocs}, but that of its data is ${unicodeInData}.`);
  }

  console.log(problems ? `${problems} doc/code mismatch(es).` : 'Docs match code OK.');
  return problems ? 1 : 0;
}

exit(main());
