import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deploymentMetadata } from '../packages/publish/src/index';
import {
  assertCommitProgression,
  assertDeployment,
  awaitDeployment,
  digestDirectory,
  mainCommit,
  verifyPublishedCatalog,
} from './deployment';
import { run } from './lib/process';

const commit = run('git', ['rev-parse', 'HEAD']);
const previewOnly = process.argv.includes('--preview');
const { builtAt: _builtAt, ...expected } = deploymentMetadata(commit);
const dist = join(process.cwd(), 'apps/site/dist');
const artifactHash = await digestDirectory(dist);
const metadata: unknown = JSON.parse(
  await readFile(join(dist, 'deployment.json'), 'utf8'),
);
assertDeployment(metadata, expected, previewOnly ? commit : await mainCommit());

const prod = 'https://models.lmspeed.net';
const preview = 'https://models-preview.lmspeed.net';
const live = previewOnly
  ? undefined
  : await fetch(`${prod}/deployment.json`, {
      cache: 'no-cache',
      signal: AbortSignal.timeout(30000),
    }).catch(() => undefined);
let publishedCommit: string | undefined;
if (live?.ok) {
  // Commit ancestry protects the rollout across both deployment metadata versions.
  const { commit: published } = (await live.json()) as { commit?: unknown };
  if (typeof published !== 'string' || !/^[a-f0-9]{40}$/.test(published))
    throw new Error('Production has invalid commit metadata');
  assertCommitProgression(published, commit);
  publishedCommit = published;
}
const wrangler = (args: string[]) =>
  run('pnpm', ['--dir', 'apps/site', 'exec', 'wrangler', ...args], {
    timeout: 600000,
  });
const alchemy = (stage: string) => {
  const output = run(
    'pnpm',
    ['exec', 'alchemy', 'deploy', '--stage', stage, '--yes'],
    { timeout: 600000 },
  );
  process.stdout.write(`${output}\n`);
};

let old: string | undefined;
if (!previewOnly) {
  try {
    const deployments = JSON.parse(
      wrangler(['deployments', 'list', '--json']),
    ) as Array<{ versions: Array<{ version_id: string }> }>;
    old = deployments[0]?.versions[0]?.version_id;
  } catch (error) {
    if (live?.ok) throw error;
  }
}
alchemy('preview');
await awaitDeployment(preview, expected);
await verifyPublishedCatalog(preview, expected);
await awaitDeployment(preview, expected);
if ((await digestDirectory(dist)) !== artifactHash)
  throw new Error('Static artifact changed after preview verification');
if (previewOnly) {
  console.log(
    JSON.stringify({ status: 'preview_verified', ...expected, artifactHash }),
  );
  process.exit(0);
}

await mkdir('.deploy', { recursive: true });
assertDeployment(metadata, expected, await mainCommit());
try {
  alchemy('production');
  await awaitDeployment(prod, expected);
  await verifyPublishedCatalog(prod, expected);
  await awaitDeployment(prod, expected);
  await writeFile(
    '.deploy/result.json',
    JSON.stringify(
      {
        ...expected,
        artifactHash,
        previousVersion: old,
        status: 'verified',
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
} catch (error) {
  if (old) {
    wrangler([
      'rollback',
      old,
      '--message',
      `Automatic rollback after failed smoke for ${commit}`,
    ]);
    const restored = await fetch(`${prod}/deployment.json`, {
      cache: 'no-cache',
      signal: AbortSignal.timeout(30000),
    });
    if (!restored.ok)
      throw new Error(`Rollback metadata HTTP ${restored.status}`, {
        cause: error,
      });
    const { commit: restoredCommit } = (await restored.json()) as {
      commit?: unknown;
    };
    if (publishedCommit && restoredCommit !== publishedCommit)
      throw new Error(
        'Rollback did not restore the previously published commit',
        {
          cause: error,
        },
      );
  }
  await writeFile(
    '.deploy/result.json',
    JSON.stringify({
      commit,
      previousVersion: old,
      status: old ? 'rolled_back' : 'failed_initial_deployment',
      error: String(error),
    }),
  );
  throw error;
}
