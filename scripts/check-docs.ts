import { execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter(Boolean);
if (
  files.some((path) =>
    /(^|\/)\.env(?:\.|$)|(^|\/)\.npmrc$|credentials\.toml$|\.pypirc$/.test(
      path,
    ),
  )
)
  throw new Error('Private configuration must not be committed');
for (const file of [
  'README.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'CHANGELOG.md',
  'AGENTS.md',
  'NOTICE.md',
  'logos/NOTICE.md',
]) {
  if ((await readFile(file, 'utf8')).length < 30)
    throw new Error(`Incomplete documentation: ${file}`);
}
const notice = await readFile('NOTICE.md', 'utf8');
for (const [heading, attribution] of [
  [
    'models.dev',
    /anomalyco\/models\.dev[\s\S]*MIT License[\s\S]*Copyright \(c\) \d{4} models\.dev/,
  ],
  [
    'LobeHub Icons',
    /@lobehub\/icons-static-svg[\s\S]*MIT License[\s\S]*Copyright \(c\) \d{4} LobeHub/,
  ],
] as const) {
  const section = notice
    .split(/^## /m)
    .find((text) => text.startsWith(`${heading}\n`));
  if (
    !section ||
    !attribution.test(section) ||
    !section.includes('Permission is hereby granted')
  )
    throw new Error(`Missing MIT attribution for ${heading}`);
}
for (const file of [
  'sdk/javascript/README.md',
  'sdk/python/README.md',
  'sdk/rust/README.md',
  'sdk/go/README.md',
])
  await stat(file);
process.stdout.write(
  'Documentation, attribution and tracked configuration checks passed.\n',
);
