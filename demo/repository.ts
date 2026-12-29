import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COMMITS = 40;
const CULPRIT = 27;
const PARTS = ['header', 'body', 'footer'];

const IN_SEQUENCE = `
  for (const part of PARTS) parts.push(await read(part));`;
const IN_PARALLEL = `
  await Promise.all(PARTS.map(async (part) => parts.push(await read(part))));`;

const page = (loop: string) => `import { readFile } from 'node:fs/promises';

const PARTS = ${JSON.stringify(PARTS)};
const read = (part) => readFile(new URL(\`parts/\${part}.html\`, import.meta.url), 'utf8');

export async function renderPage() {
  const parts = [];${loop}
  return parts.join('');
}
`;

const PAGE_TEST = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderPage } from './page.js';

test('renders the parts in order', async () => {
  assert.match(await renderPage(), /<header>.*<main>.*<footer>/s);
});
`;

export function createRepository(directory: string): { good: string; culprit: string; bad: string } {
  const write = (path: string, text: string) => writeFileSync(join(directory, path), text);
  const git = (minute: number, ...args: string[]) => {
    // fixed dates and identity, so the hashes are the same everywhere
    const date = new Date(Date.UTC(2026, 0, 5, 9, minute)).toISOString();
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 'Demo',
      GIT_AUTHOR_EMAIL: 'demo@example.com',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: 'Demo',
      GIT_COMMITTER_EMAIL: 'demo@example.com',
      GIT_COMMITTER_DATE: date,
    };
    return execFileSync('git', args, { cwd: directory, env, encoding: 'utf8' }).trim();
  };
  const commit = (minute: number, subject: string) => {
    git(minute, 'add', '--all');
    git(minute, 'commit', '--quiet', '--message', subject);
    return git(minute, 'rev-parse', 'HEAD');
  };

  mkdirSync(join(directory, 'parts'), { recursive: true });
  const manifest = { name: 'page', version: '1.0.0' };
  write('package.json', JSON.stringify({ ...manifest, type: 'module' }));
  write('package-lock.json', JSON.stringify({ ...manifest, lockfileVersion: 3, packages: { '': manifest } }));
  write('page.js', page(IN_SEQUENCE));
  write('page.test.js', PAGE_TEST);
  write('parts/header.html', '<header>Edition 0</header>\n');
  write('parts/body.html', '<main>Edition 0</main>\n');
  write('parts/footer.html', '<footer>Edition 0</footer>\n');
  git(0, 'init', '--quiet', '--initial-branch=main');
  const good = commit(0, 'Renders a page from three parts');

  let culprit = '';
  let bad = '';
  for (let i = 1; i <= COMMITS; i++) {
    if (i === CULPRIT) {
      write('page.js', page(IN_PARALLEL));
      culprit = bad = commit(i, 'Reads the parts in parallel');
    } else {
      const part = PARTS[i % PARTS.length];
      const tag = part === 'body' ? 'main' : part;
      write(`parts/${part}.html`, `<${tag}>Edition ${i}</${tag}>\n`);
      bad = commit(i, `Updates the ${part} to edition ${i}`);
    }
  }
  return { good, culprit, bad };
}
