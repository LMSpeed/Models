import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';

const base = process.env.CI_BASE;
const head = process.env.CI_HEAD ?? 'HEAD';
if (base && !/^[a-f0-9]{40}$/.test(base))
  throw new Error('Invalid comparison base');
if (head !== 'HEAD' && !/^[a-f0-9]{40}$/.test(head))
  throw new Error('Invalid comparison head');
const files = execFileSync(
  'git',
  base && !/^0+$/.test(base)
    ? [
        'diff',
        '--name-only',
        '--no-renames',
        '-z',
        ...(process.env.CI_PULL_REQUEST === 'true' ? ['--merge-base'] : []),
        base,
        head,
        '--',
      ]
    : ['ls-tree', '-r', '--name-only', '-z', head],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean);
const docs = (file: string) =>
  /^(docs\/|LICENSE$)|\.md$/i.test(file) &&
  !/^(?:\.github\/workflows\/|\.github\/sync-models\/)/.test(file);
const data = (file: string) =>
  /^(developers\/|models\/|providers\/|\.sync\/|coverage\/|aliases\.toml$)/.test(
    file,
  );
const docsOnly = files.length > 0 && files.every(docs);
const dataOnly = files.length > 0 && files.every(data);
const code = !docsOnly && !dataOnly;
const result = {
  docs_only: String(docsOnly),
  data_only: String(dataOnly),
  code: String(code),
  sdk: String(code),
  build: String(!docsOnly),
};
if (process.env.GITHUB_OUTPUT)
  await appendFile(
    process.env.GITHUB_OUTPUT,
    Object.entries(result)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
  );
console.log(JSON.stringify({ files: files.length, ...result }));
