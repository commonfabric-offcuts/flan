#!/usr/bin/env node
/**
 * The `flan` CLI, per `docs/manual/flan-cmd/README.md`: the Node-facing layer
 * only. The tool itself is `Flan.run()`; `@this/cli-node`'s `NodeIo`
 * supplies it with the real stdout, stderr, files, terminal facts, and
 * version, and this file exits with its status.
 */

import { NodeIo } from '@this/cli-node';
import { Fabrival } from '@this/fabrival';

import { Flan } from '#x/Flan';

/**
 * Runs the tool and exits with its status.
 */
async function main() {
  await Fabrival.init();

  const io     = new NodeIo(Flan.OUTPUT_BUFFER_SIZE);
  const status = Flan.run(io.args, {
    ...io.facts,
    version:         io.versionOf(
      (typeof FLAN_VERSION === 'string') ? FLAN_VERSION : null,
      new URL('../package.json', import.meta.url)),
    queryBackground: () => io.queryBackground(1),
    terminal:        io.terminal,
    write:           io.write,
    writeBytes:      io.writeBytes,
    openSource:      io.openSource,
    openOutput:      io.openOutput
  });

  io.exit(status);
}

main();
