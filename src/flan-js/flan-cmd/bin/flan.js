#!/usr/bin/env node
/**
 * The `flan` CLI, per `docs/tools/flan.md`: the Node-facing layer
 * only. The tool itself is `FlanCmd.run()`; `@this/cli-node`'s `NodeIo`
 * supplies it with the real stdout, stderr, files, terminal facts, version,
 * and process exit (for a run which ends at once), and this file exits with
 * its status.
 */

import { NodeIo, NodeRepl } from '@this/cli-node';
import { Flan } from '@this/flan';

import { FlanCmd } from '#x/FlanCmd';
import { FlanRepl } from '#x/FlanRepl';

/**
 * Runs the tool and exits with its status.
 */
async function main() {
  await Flan.init();

  const io      = new NodeIo(FlanCmd.OUTPUT_BUFFER_SIZE);
  const version = io.versionOf(
    (typeof FLAN_VERSION === 'string') ? FLAN_VERSION : null,
    new URL('../package.json', import.meta.url));
  const envIo   = {
    ...io.facts,
    version,
    queryBackground: () => io.queryBackground(),
    terminal:        io.terminal,
    write:           io.write,
    writeBytes:      io.writeBytes,
    exit:            (exitStatus) => io.exit(exitStatus),
    closeOutput:     (fd) => io.closeOutput(fd),
    openSource:      io.openSource,
    kindOf:          (path) => io.kindOf(path),
    subDirectory:    (path, follow) => io.subDirectory(path, follow),
    openOutput:      io.openOutput
  };

  if (envIo.stdinIsTTY) {
    const replOpts = FlanCmd.parseReplOptions(io.args, envIo);

    if (replOpts.exitStatus !== null) {
      io.exit(replOpts.exitStatus);
    } else if (replOpts.interactive) {
      const session = new FlanRepl(envIo, { tty: replOpts.tty ?? undefined });
      const status  = await NodeRepl.run(session, {
        version,
        terminalType:      envIo.env.TERM,
        takeTerminalInput: () => io.takeTerminalInput()
      });

      io.exit(session.end(status));
    }
  }

  const status = FlanCmd.run(io.args, envIo);

  io.exit(status);
}

main();
