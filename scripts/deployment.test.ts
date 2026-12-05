import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  assertCommitProgression,
  assertDeployment,
  digestDirectory,
} from './deployment';

it('user deploys a newer commit from a shallow build checkout while older commits remain rejected', async () => {
  // Given a real repository and the depth-one checkout used by Workers Builds.
  const root = await mkdtemp(join(tmpdir(), 'model-shallow-deploy-'));
  const source = join(root, 'source');
  const checkout = join(root, 'build');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  try {
    git(root, 'init', '--quiet', '--initial-branch=main', source);
    git(source, 'config', 'user.name', 'Deployment test');
    git(source, 'config', 'user.email', 'deployment@example.test');
    await writeFile(
      join(source, 'spec.json'),
      '{"schemaVersion":2,"model":"first"}',
    );
    git(source, 'add', '.');
    git(source, 'commit', '--quiet', '-m', 'Published version');
    const published = git(source, 'rev-parse', 'HEAD');
    await writeFile(
      join(source, 'spec.json'),
      '{"schemaVersion":2,"model":"second"}',
    );
    git(source, 'commit', '--quiet', '-am', 'Next version');
    const next = git(source, 'rev-parse', 'HEAD');
    git(root, 'clone', '--quiet', '--depth=1', `file://${source}`, checkout);
    expect(git(checkout, 'rev-parse', '--is-shallow-repository')).toBe('true');
    // When deployment checks whether the currently served commit precedes the candidate.
    assertCommitProgression(published, next, checkout);
    // Then a valid forward deployment succeeds without allowing a rollback to pass as a new deployment.
    expect(git(checkout, 'rev-parse', '--is-shallow-repository')).toBe('false');
    expect(() => assertCommitProgression(next, published, checkout)).toThrow();
  } finally {
    await rm(root, { recursive: true });
  }
});

it('user cannot deploy a stale commit or an artifact from a different catalog build', () => {
  // Given a v2 artifact tied to a specific commit and catalog.
  const expected = {
    schemaVersion: 2,
    commit: 'a'.repeat(40),
    buildHash: 'b'.repeat(64),
    counts: { developers: 1, models: 2, providers: 3, providerModels: 4 },
    builtAt: '2026-12-05T00:00:00.000Z',
  } as const;
  // When the release verifies the generated metadata against a candidate branch and catalog.
  const verify = (artifact: unknown, head = expected.commit) =>
    assertDeployment(artifact, expected, head);
  // Then only metadata for the same commit, counts and build hash is accepted.
  expect(verify(expected)).toEqual(expected);
  expect(() => verify(expected, 'c'.repeat(40))).toThrow('superseded');
  expect(() => verify({ ...expected, commit: 'd'.repeat(40) })).toThrow(
    'artifact',
  );
  expect(() => verify({ ...expected, buildHash: 'e'.repeat(64) })).toThrow(
    'artifact',
  );
  expect(() =>
    verify({ ...expected, counts: { ...expected.counts, models: 1 } }),
  ).toThrow('artifact');
  expect(() => verify({ ...expected, builtAt: 'yesterday' })).toThrow(
    'Invalid deployment metadata',
  );
});

it('user deploys identical static bytes after preview verification', async () => {
  // Given actual static files generated in an isolated directory.
  const directory = await mkdtemp(join(tmpdir(), 'model-deploy-'));
  try {
    await writeFile(
      join(directory, 'api.json'),
      '{"schemaVersion":2,"models":{}}',
    );
    await writeFile(join(directory, 'index.html'), '<h1>LMSpeed</h1>');
    const before = await digestDirectory(directory);
    // When a file changes after preview verification.
    await writeFile(
      join(directory, 'api.json'),
      '{"schemaVersion":2,"models":{"example/model":{}}}',
    );
    const changed = await digestDirectory(directory);
    await writeFile(
      join(directory, 'api.json'),
      '{"schemaVersion":2,"models":{}}',
    );
    // Then the digest detects changed bytes and is reproducible for the original artifact.
    expect(changed).not.toBe(before);
    expect(await digestDirectory(directory)).toBe(before);
  } finally {
    await rm(directory, { recursive: true });
  }
});
