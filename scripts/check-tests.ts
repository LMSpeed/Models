import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { inspectTestSource } from './test-governance';

const files = execFileSync(
  'git',
  [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    '*.test.ts',
    '*.spec.ts',
  ],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean);
const findings = [];
for (const file of new Set(files)) {
  const source = await readFile(file, 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    },
  );
  if (source === undefined) continue; // A tracked test can be deleted in a local working tree.
  for (const finding of inspectTestSource(source, file))
    findings.push({ file, ...finding });
}
if (findings.length)
  throw new Error(
    findings.map((item) => `${item.file}:${item.line} ${item.rule}`).join('\n'),
  );
process.stdout.write(
  `Behavior governance passed for ${files.length} TypeScript test files.\n`,
);
