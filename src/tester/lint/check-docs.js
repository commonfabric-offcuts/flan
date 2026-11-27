/**
 * Checks that the manual restates code exactly where it quotes it. Usage:
 *
 *     node check-docs.js <project-dir>
 *
 * Today that is the two default palettes: the record texts `LIGHT_TEXT` and
 * `DARK_TEXT` in `src/fabrival-js/cli-common/export/DefaultPalette.js` must
 * appear verbatim as the fenced blocks following "The `light` palette:" and
 * "The `dark` palette:" in `docs/manual/fvi/fvi-tty.md`. The code is the
 * single source; this check keeps the manual honest when it changes.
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
 * Extracts the fenced block that follows a line ending in the given lead-in.
 *
 * @param {string} manual The manual text.
 * @param {string} leadIn The text the preceding line ends with.
 * @returns {string} The block's content, without the fences.
 */
function fencedBlockAfter(manual, leadIn) {
  const lines = manual.split('\n');
  const at    = lines.findIndex((line) => line.endsWith(leadIn));

  if ((at < 0) || (lines[at + 1] !== '') || (lines[at + 2] !== '```')) {
    throw new Error(`No fenced block after "${leadIn}" in the manual.`);
  }

  const end = lines.indexOf('```', at + 3);

  return lines.slice(at + 3, end).join('\n');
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
    `${projectDir}/src/fabrival-js/cli-common/export/DefaultPalette.js`, 'utf-8');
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

  console.log(problems ? `${problems} doc/code mismatch(es).` : 'Docs match code OK.');
  return problems ? 1 : 0;
}

exit(main());
