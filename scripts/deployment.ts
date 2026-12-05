import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { hashText } from '../packages/core/src/index';
import type { DeploymentMetadata } from '../packages/publish/src/index';
import { run } from './lib/process';

const deploymentSchema = z.strictObject({
  schemaVersion: z.literal(2),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  buildHash: z.string().regex(/^[a-f0-9]{64}$/),
  counts: z.strictObject({
    developers: z.int().nonnegative(),
    models: z.int().nonnegative(),
    providers: z.int().nonnegative(),
    providerModels: z.int().nonnegative(),
  }),
  builtAt: z.iso.datetime(),
});

type DeploymentIdentity = Omit<DeploymentMetadata, 'builtAt'>;

export function assertCommitProgression(
  published: string,
  candidate: string,
  cwd = process.cwd(),
): void {
  if (run('git', ['rev-parse', '--is-shallow-repository'], { cwd }) === 'true')
    run(
      'git',
      [
        'fetch',
        '--unshallow',
        '--no-tags',
        'origin',
        '+refs/heads/main:refs/remotes/origin/main',
      ],
      { cwd, timeout: 30000 },
    );
  run('git', ['merge-base', '--is-ancestor', published, candidate], { cwd });
}

export function assertDeployment(
  artifact: unknown,
  expected: DeploymentIdentity,
  head: string,
): DeploymentMetadata {
  if (head !== expected.commit)
    throw new Error('A newer main commit superseded this deployment');
  const parsed = deploymentSchema.safeParse(artifact);
  if (!parsed.success)
    throw new Error('Invalid deployment metadata', { cause: parsed.error });
  const actual = parsed.data;
  const countKeys = [
    'developers',
    'models',
    'providers',
    'providerModels',
  ] as const;
  if (
    actual.commit !== expected.commit ||
    actual.buildHash !== expected.buildHash ||
    countKeys.some((key) => actual.counts[key] !== expected.counts[key])
  )
    throw new Error(
      'Static artifact does not belong to this commit and dataset',
    );
  return actual;
}

export async function verifyPublishedCatalog(
  base: string,
  expected: DeploymentIdentity,
) {
  const request = (path: string, init?: RequestInit) =>
    fetch(new URL(path, base), { ...init, signal: AbortSignal.timeout(30000) });
  const get = async (path: string) => {
    const response = await request(path, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`${path} HTTP ${response.status}`);
    return response;
  };
  const [index, provider, model, logo, html] = await Promise.all([
    get('/v2/index.json'),
    get('/v2/providers/openai.json'),
    get('/v2/models/openai/gpt-5.json'),
    get('/v2/logos/openai.svg'),
    get('/'),
  ]);
  const shard = await provider.text();
  const published = await index.json();
  if (
    published.schemaVersion !== 2 ||
    published.buildHash !== expected.buildHash ||
    published.providers?.openai?.hash !== hashText(shard)
  )
    throw new Error('Provider shard does not match the published index');
  const modelCard = await model.json();
  if (
    modelCard.id !== 'openai/gpt-5' ||
    !Array.isArray(modelCard.providers) ||
    !modelCard.providers.includes('openai') ||
    JSON.parse(shard).id !== 'openai'
  )
    throw new Error('Published model and provider identities do not match');
  if (
    !logo.headers.get('content-type')?.includes('image/svg+xml') ||
    !(await logo.text()).includes('<svg')
  )
    throw new Error('Published logo is unavailable');
  if (!(await html.text()).includes('/v2/api.json'))
    throw new Error('Published homepage does not link to the v2 API');
  if (provider.headers.get('access-control-allow-origin') !== '*')
    throw new Error('Missing public CORS');
  const etag = provider.headers.get('etag');
  if (
    !etag ||
    (
      await request('/v2/providers/openai.json', {
        headers: { 'if-none-match': etag },
      })
    ).status !== 304
  )
    throw new Error('Provider shard conditional revalidation failed');
}

export async function digestDirectory(directory: string): Promise<string> {
  const hash = createHash('sha256');
  async function visit(path: string): Promise<void> {
    for (const entry of (await readdir(path, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name, 'en'),
    )) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full);
      else {
        hash.update(relative(directory, full).replaceAll('\\', '/'));
        hash.update(await readFile(full));
      }
    }
  }
  await visit(directory);
  return hash.digest('hex');
}

export async function mainCommit(): Promise<string> {
  const response = await fetch(
    'https://api.github.com/repos/LMSpeed/models/git/ref/heads/main',
    {
      headers: {
        accept: 'application/vnd.github+json',
        ...(process.env.GH_TOKEN
          ? { authorization: `Bearer ${process.env.GH_TOKEN}` }
          : {}),
      },
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!response.ok)
    throw new Error(`Cannot verify main: HTTP ${response.status}`);
  const value = (await response.json()) as { object: { sha: string } };
  if (!/^[a-f0-9]{40}$/.test(value.object.sha))
    throw new Error('Invalid main commit');
  return value.object.sha;
}

export async function awaitDeployment(
  base: string,
  expected: DeploymentIdentity,
  options: { retryDelayMs?: number } = {},
): Promise<DeploymentMetadata> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(new URL('/deployment.json', base), {
        cache: 'no-cache',
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok)
        throw new Error(`Deployment metadata HTTP ${response.status}`);
      return assertDeployment(await response.json(), expected, expected.commit);
    } catch (error) {
      lastError = error;
      if (attempt < 3)
        await new Promise((resolve) =>
          setTimeout(resolve, options.retryDelayMs ?? 30000),
        );
    }
  }
  throw new Error(
    `Static artifact unavailable after 3 attempts: ${String(lastError)}`,
  );
}
