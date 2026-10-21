#!/usr/bin/env node
//
// The `fvi` CLI. Placeholder until BL-007: parses no options, reads no input,
// and reports what it is.

import { argv, exit } from 'node:process';

import { IdentifierUtil } from 'fabrival';

const args = argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log('fvi: Fabric Value Inspector (placeholder; see BL-007)');
  exit(0);
}

if (args.length > 0) {
  console.error(`fvi: Not yet implemented. (Got ${args.length} argument(s); ` +
    `first is${IdentifierUtil.isIdentifier(args[0]) ? '' : ' not'} an identifier.)`);
  exit(1);
}

console.error('fvi: Not yet implemented.');
exit(1);
