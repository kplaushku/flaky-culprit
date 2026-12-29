import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COMMITS = 40;
const PARTS = ['header', 'body'];

/** Delays of a slow service. The body overtakes the header in 24% of the runs. */
const SERVICE = `import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const FASTEST = { header: 2, body: 4 };

export async function fetchPart(part) {
  await sleep(FASTEST[part] + 2 * Math.floor(5 * Math.random()));
  return readFileSync(new URL(\`parts/\${part}.html\`, import.meta.url), 'utf8');
}
`;

const IN_SEQUENCE = `
  for (const part of PARTS) parts.push(await fetchPart(part));`;
// bug: the parts are joined in order of arrival
const IN_PARALLEL = `
  await Promise.all(PARTS.map(async (part) => parts.push(await fetchPart(part))));`;

const page = (parts: string[], loop: string) => `import { fetchPart } from './service.js';

export const PARTS = ${JSON.stringify(parts)};

export async function renderPage() {
  const parts = [];${loop}
  return parts.join('');
}
`;

const PAGE_TEST = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PARTS, renderPage } from './page.js';

test('renders the parts in order', async () => {
  const ids = [...(await renderPage()).matchAll(/id="(\\w+)"/g)].map(([, id]) => id);
  assert.deepEqual(ids, PARTS);
});
`;

interface Variation {
  culpritAt?: number;
  parts?: string[];
  service?: string;
}

export function createRepository(
  directory: string,
  { culpritAt = 27, parts = PARTS, service = SERVICE }: Variation = {},
) {
  const write = (path: string, text: string) => writeFileSync(join(directory, path), text);
  const writePart = (part: string, edition: number) =>
    write(`parts/${part}.html`, `<section id="${part}">Edition ${edition}</section>\n`);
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
  write('service.js', service);
  write('page.js', page(parts, IN_SEQUENCE));
  write('page.test.js', PAGE_TEST);
  for (const part of parts) writePart(part, 0);
  git(0, 'init', '--quiet', '--initial-branch=main');
  const good = commit(0, 'Renders a page from its parts');

  let culprit = '';
  let bad = '';
  for (let i = 1; i <= COMMITS; i++) {
    if (i === culpritAt) {
      write('page.js', page(parts, IN_PARALLEL));
      culprit = bad = commit(i, 'Fetches the parts in parallel');
    } else {
      const part = parts[i % parts.length];
      writePart(part, i);
      bad = commit(i, `Updates the ${part} to edition ${i}`);
    }
  }
  return { good, culprit, bad };
}
