/**
 * Checks that the manual restates code exactly where it quotes it. Usage:
 *
 *     node check-docs.js <project-dir>
 *
 * Today that is:
 *
 * * The two default palettes: the record texts `LIGHT_TEXT` and `DARK_TEXT`
 *   in `src/flan-js/std-tty/export/DefaultPalette.js` must appear verbatim
 *   as the fenced blocks following "The `light` palette:" and "The `dark`
 *   palette:" in `docs/manual/fvi/fvi-tty.md`.
 * * Flan's reserved words: the words of `WORDS` in
 *   `src/flan-js/flan-parse/export/ReservedWords.js` must be exactly the
 *   words in the table of the "Reserved words" section of
 *   `docs/manual/flan/grammar.md`, in the same order.
 *
 * The code is the single source; this check keeps the manual honest when it
 * changes.
 *
 * Exits 0 if all is well, 1 with a report if not, 2 on usage problems.
 */

import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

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
 * Runs the check.
 *
 * @returns {number} The exit status.
 */
function main() {
  const projectDir = argv[2];

  if (!projectDir || (argv.length !== 3)) {
    console.error('Usage: node check-docs.js <project-dir>');
    return 2;
  }

  const paletteSource = readFileSync(
    `${projectDir}/src/flan-js/std-tty/export/DefaultPalette.js`, 'utf-8');
  const manual = readFileSync(`${projectDir}/docs/manual/fvi/fvi-tty.md`, 'utf-8');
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
      console.error(`docs/manual/fvi/fvi-tty.md: the block after "${leadIn}" differs from \`${name}\`.`);
    }
  }

  const wordsInCode = reservedWordsInCode(readFileSync(
    `${projectDir}/src/flan-js/flan-parse/export/ReservedWords.js`, 'utf-8'));
  const wordsInDocs = reservedWordsInDocs(readFileSync(
    `${projectDir}/docs/manual/flan/grammar.md`, 'utf-8'));

  if (wordsInCode.join(' ') !== wordsInDocs.join(' ')) {
    problems++;
    console.error('docs/manual/flan/grammar.md: the reserved-word table differs '
      + 'from `ReservedWords.WORDS`.');
    console.error(`  code: ${wordsInCode.join(' ')}`);
    console.error(`  docs: ${wordsInDocs.join(' ')}`);
  }

  console.log(problems ? `${problems} doc/code mismatch(es).` : 'Docs match code OK.');
  return problems ? 1 : 0;
}

exit(main());
