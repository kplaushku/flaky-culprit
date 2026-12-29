import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRepository } from './repository.ts';

const directory = mkdtempSync(join(tmpdir(), 'flaky-culprit-demo-'));
try {
  const { good, culprit } = createRepository(directory);
  const args = ['--good', good.slice(0, 7), '--setup', 'npm ci --offline', '--test', 'node --test'];
  console.log(`$ flaky-culprit ${args.map((arg) => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n`);
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  process.exitCode =
    spawnSync(process.execPath, [cli, ...args], { cwd: directory, stdio: 'inherit' }).status ?? 1;
  console.log(`\nThe answer it should give is ${culprit.slice(0, 7)}.`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
