#!/usr/bin/env node
import { run } from '../src/cli.js';
import { plain } from '../src/output.js';

try {
  console.log(await run(process.argv.slice(2)));
} catch (error) {
  console.error('kalshi: ' + plain(error.message));
  process.exitCode = 1;
}
