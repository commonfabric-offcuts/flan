/**
 * Runs a bundle made by `build-bundle.js` in headless Chromium via Playwright,
 * and reports results Jest-style. Usage: `node run.js <bundle-dir>`. Exits
 * nonzero if any test fails or the page throws.
 */

import { resolve } from 'node:path';
import { argv, exit } from 'node:process';
import { pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

async function main() {
  const [bundleDir] = argv.slice(2);

  if (!bundleDir) {
    console.error('Usage: run.js <bundle-dir>');
    return 2;
  }

  const pageUrl  = pathToFileURL(resolve(bundleDir, 'index.html')).href;

  // The bundle is a module script, which a `file:` page may only load with
  // file access allowed (it is otherwise a cross-origin fetch from a null
  // origin).
  const browser  = await chromium.launch({
    args: ['--allow-file-access-from-files']
  });
  const page     = await browser.newPage();
  const problems = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      console.log(`[browser ${msg.type()}] ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    problems.push(`Page error: ${err.message}`);
  });

  await page.goto(pageUrl);

  // A module script runs deferred, so wait for the harness to be defined.
  await page.waitForFunction(
    () => typeof globalThis.__fabrivalRunTests === 'function');

  const results = await page.evaluate(() => globalThis.__fabrivalRunTests());

  await browser.close();

  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const r of results) {
    switch (r.status) {
      case 'passed': {
        passed++;
        break;
      }

      case 'skipped': {
        skipped++;
        console.log(`  SKIP ${r.name}`);
        break;
      }

      default: {
        failed++;
        console.log(`  FAIL ${r.name}\n${r.error.replace(/^/gm, '       ')}`);
        break;
      }
    }
  }

  for (const p of problems) {
    console.log(`  ${p}`);
  }

  console.log(`Browser tests: ${passed} passed, ${failed} failed, ${skipped} skipped.`);

  return ((failed === 0) && (problems.length === 0)) ? 0 : 1;
}

exit(await main());
