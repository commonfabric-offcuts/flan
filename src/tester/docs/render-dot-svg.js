/**
 * Renders a Graphviz (DOT) file as SVG. Usage:
 *
 *     node render-dot-svg.js <dot-file> <svg-file>
 *
 * Lays the graph out with Graphviz's `dot` engine, compiled to WASM (the
 * `@viz-js/viz` package, whose version the tester's lockfile pins), and
 * writes the SVG to `<svg-file>`. No Graphviz installed on the system is
 * used. The same input renders to the same SVG for a given version of the
 * package.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

import { instance } from '@viz-js/viz';

/**
 * Main.
 *
 * @returns {Promise<number>} The exit status.
 */
async function main() {
  const args = argv.slice(2);

  if (args.length !== 2) {
    console.error('Usage: node render-dot-svg.js <dot-file> <svg-file>');
    return 2;
  }

  const [dotFile, svgFile] = args;
  const viz    = await instance();
  const result = viz.render(readFileSync(dotFile, 'utf-8'),
    { engine: 'dot', format: 'svg' });

  if (result.status !== 'success') {
    for (const { level, message } of result.errors) {
      console.error(`${dotFile}: ${level ?? 'error'}: ${message.trim()}`);
    }

    return 1;
  }

  writeFileSync(svgFile, result.output);

  return 0;
}

exit(await main());
