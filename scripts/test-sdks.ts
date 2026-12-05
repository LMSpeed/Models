import { spawn } from 'node:child_process';

const languages = ['javascript', 'python', 'rust', 'go'];
const results = await Promise.allSettled(
  languages.map(
    (language) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn(
          'pnpm',
          ['exec', 'tsx', 'scripts/test-sdk.ts', language],
          { stdio: 'inherit' },
        );
        child.once('error', reject);
        child.once('exit', (code) =>
          code === 0
            ? resolve()
            : reject(new Error(`${language} failed: ${code}`)),
        );
      }),
  ),
);
const errors = results.flatMap((result) =>
  result.status === 'rejected' ? [result.reason] : [],
);
if (errors.length)
  throw new AggregateError(errors, 'SDK contract checks failed');
