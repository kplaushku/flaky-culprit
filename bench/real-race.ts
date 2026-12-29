import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRepository } from '../demo/repository.ts';

// Real races between file reads, searched with the real command line.
const FILES = ['header', 'menu', 'title', 'summary', 'body', 'notes', 'related', 'footer'];
const FILE_READS = `import { readFile } from 'node:fs/promises';

export const fetchPart = (part) => readFile(new URL(\`parts/\${part}.html\`, import.meta.url), 'utf8');
`;
const SEARCHES_PER_CULPRIT = Number(process.argv[2] ?? 5);
const CULPRITS = [1, 5, 9, 13, 17, 21, 25, 29, 33, 37];
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

interface Search {
  right: boolean;
  status: string;
  probability: number;
  failureRate: number;
  runs: number;
}

const root = mkdtempSync(join(tmpdir(), 'flaky-culprit-bench-'));
try {
  const searches = (await Promise.all(CULPRITS.map(searchRepeatedly))).flat();
  const count = (accept: (search: Search) => boolean) => searches.filter(accept).length;
  const mean = (value: (search: Search) => number) =>
    searches.reduce((sum, search) => sum + value(search), 0) / searches.length;
  console.log(`${count((s) => s.right)} of ${searches.length} searches named the culprit`);
  console.log(`${count((s) => s.status !== 'found')} ended without an answer`);
  console.log(`${(100 * mean((s) => s.probability)).toFixed(1)}% was the average probability they stated`);
  console.log(
    `${(100 * mean((s) => s.failureRate)).toFixed(0)}% was the average failure rate they estimated`,
  );
  console.log(`${mean((s) => s.runs).toFixed(0)} runs per search`);
} finally {
  rmSync(root, { recursive: true, force: true });
}

async function searchRepeatedly(culpritAt: number): Promise<Search[]> {
  const directory = join(root, String(culpritAt));
  mkdirSync(directory);
  const { good, culprit } = createRepository(directory, { culpritAt, parts: FILES, service: FILE_READS });
  const searches: Search[] = [];
  for (let i = 0; i < SEARCHES_PER_CULPRIT; i++) {
    const result = JSON.parse(await search(directory, good));
    searches.push({ ...result, right: result.culprit === culprit });
  }
  return searches;
}

function search(directory: string, good: string): Promise<string> {
  const args = [CLI, '--good', good, '--test', 'node page.test.js', '--json'];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { cwd: directory }, (error, stdout) => {
      if (error && error.code !== 3) reject(error);
      else resolve(stdout);
    });
  });
}
