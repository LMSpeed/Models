import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { z } from 'zod';

const base = process.env.CI_BASE;
const files =
  base && !/^0+$/.test(base)
    ? execFileSync(
        'git',
        [
          'diff',
          '--name-only',
          '--no-renames',
          '-z',
          ...(process.env.CI_PULL_REQUEST === 'true' ? ['--merge-base'] : []),
          base,
          process.env.CI_HEAD ?? 'HEAD',
          '--',
        ],
        { encoding: 'utf8' },
      ).split('\0')
    : [];
const changeSchema = z.strictObject({
  type: z.enum(['patch', 'minor', 'major']),
  summary: z.string().trim().min(10),
});
const records = (await readdir('.changes')).filter((file) =>
  file.endsWith('.json'),
);
for (const file of records) {
  const value: unknown = JSON.parse(await readFile(`.changes/${file}`, 'utf8'));
  if (!changeSchema.safeParse(value).success)
    throw new Error(`Invalid change record: ${file}`);
}
const publicContract = (file: string) =>
  /^packages\/core\/src\/.+\.ts$/.test(file) ||
  /^sdk\/(?:javascript\/src\/.*\.ts|python\/src\/.*\.py|rust\/src\/.*\.rs|go\/[^/]+\.go)$/.test(
    file,
  );
if (
  files.some(
    (file) => publicContract(file) && !/(?:\.test\.ts|_test\.go)$/.test(file),
  ) &&
  !files.includes('release.json') &&
  !records.some((file) => files.includes(`.changes/${file}`))
)
  throw new Error(
    'Public v2 SDK or schema changes require a .changes JSON record',
  );
