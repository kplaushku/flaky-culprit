import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

test('prints the usage and exits with 2 when called without arguments', () => {
  const { status, stderr } = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
  assert.equal(status, 2);
  assert.match(stderr, /Usage: flaky-culprit --good <rev> --test <command>/);
});
