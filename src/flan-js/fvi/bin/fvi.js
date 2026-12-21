#!/usr/bin/env node
/**
 * The `fvi` CLI, per `docs/manual/fvi/README.md`: the Node-facing layer only.
 * The tool itself is `Fvi.run()`; `@this/cli-node`'s `NodeIo` supplies it
 * with the real stdout, stderr, files, terminal facts, version, and process
 * exit (for a run which ends at once), and this file exits with its status.
 */

import { NodeIo } from '@this/cli-node';
import { Flan } from '@this/flan';

import { Fvi } from '#x/Fvi';

/**
 * Runs the tool and exits with its status.
 */
async function main() {
  await Flan.init();

  const io     = new NodeIo(Fvi.OUTPUT_BUFFER_SIZE);
  const status = Fvi.run(io.args, {
    ...io.facts,
    version:         io.versionOf(
      (typeof FVI_VERSION === 'string') ? FVI_VERSION : null,
      new URL('../package.json', import.meta.url)),
    queryBackground: () => io.queryBackground(),
    terminal:        io.terminal,
    write:           io.write,
    writeBytes:      io.writeBytes,
    exit:            (exitStatus) => io.exit(exitStatus),
    openSource:      io.openSource,
    openOutput:      io.openOutput
  });

  io.exit(status);
}

main();
