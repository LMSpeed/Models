import { execFile, execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { parseToml, serializeToml } from '../packages/core/src/index';
import { readUpstreamState, serializeUpstreamState } from './catalog-coverage';
import { fetchModelSpecs, importUpstreamCatalog } from './upstream-catalog';

const cli = resolve('scripts/sync.ts');
const tsx = resolve('node_modules/tsx/dist/cli.mjs');

async function write(root: string, file: string, content: string) {
  const path = join(root, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

function git(root: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Catalog Tests',
      '-c',
      'user.email=tests@example.com',
      ...args,
    ],
    { cwd: root, encoding: 'utf8' },
  ).trim();
}

function commit(root: string) {
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Catalog source');
}

it('user receives a complete snapshot after a stalled body and a clear failure if both reads stall', async () => {
  // Given a real HTTP response that stalls after sending its JSON header.
  let allowRecovery = true;
  let interrupted = false;
  const snapshot = {
    sha256: 'a'.repeat(64),
    data: { developers: {}, models: {}, aliases: { models: [] } },
  };
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    if (allowRecovery && interrupted) response.end(JSON.stringify(snapshot));
    else {
      interrupted = true;
      response.write('{');
    }
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing HTTP listener');
    const url = `http://127.0.0.1:${address.port}/model-specs`;
    // When a new request can download the complete snapshot after the first stalls.
    // Then the caller sees the validated snapshot in the same run.
    await expect(fetchModelSpecs(url, [400, 2000])).resolves.toEqual(snapshot);
    // When the server keeps stalling, then the second deadline ends the sync.
    allowRecovery = false;
    await expect(fetchModelSpecs(url, [100, 200])).rejects.toThrow(
      'LMSpeed model specs timed out after 200 ms',
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

it('user gets no timestamp churn and can apply a real upstream update as a patch', async () => {
  // Given a pinned Git source, an HTTP model specs source, and a checked-in catalog.
  const sandbox = await mkdtemp(join(tmpdir(), 'v2-sync-'));
  const upstream = join(sandbox, 'upstream');
  const catalog = join(sandbox, 'catalog');
  let version = 'a';
  let gatewayTimedOut = false;
  const server = createServer((request, response) => {
    if (request.url !== '/model-specs') {
      response.writeHead(404).end();
      return;
    }
    if (gatewayTimedOut) {
      gatewayTimedOut = false;
      response.writeHead(504).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        sha256: version.repeat(64),
        data: {
          developers:
            version === 'c'
              ? { example: { name: 'Example', website: 'https://example.org' } }
              : {},
          models: {},
          aliases: { models: [] },
        },
      }),
    );
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing HTTP listener');
  const url = `http://127.0.0.1:${address.port}/model-specs`;
  const provider = 'providers/example/provider.toml';
  const outputs = join(sandbox, 'github-output');
  const runSync = (out: string) =>
    promisify(execFile)(process.execPath, [tsx, cli, '--out', out], {
      cwd: catalog,
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputs,
        MODELS_DEV_SOURCE: upstream,
        MODEL_SPECS_SOURCE: url,
      },
      timeout: 15_000,
    });
  try {
    await write(upstream, 'LICENSE', 'MIT');
    await write(
      upstream,
      'labs/example/lab.toml',
      'schema = 2\nname = "Example"\n',
    );
    await write(
      upstream,
      'models/example/example.toml',
      'schema = 2\nname = "Example"\ntype = "chat"\n[modalities]\ninput = ["text"]\noutput = ["text"]\n[capabilities]\n',
    );
    await write(upstream, provider, 'schema = 2\nname = "Before"\n');
    await write(
      upstream,
      'packages/core/src/generate-v2.ts',
      'const DEFAULT_NPM_BASE_URLS: Record<string, string> = {\n};\n',
    );
    git(upstream, 'init', '-q', '-b', 'dev');
    commit(upstream);
    const { state } = await importUpstreamCatalog(upstream, url);
    for (const [file, { value }] of Object.entries(state.files)) {
      const header = file === provider ? '# Maintainer notes\n\n' : '';
      await write(catalog, file, header + serializeToml(value));
    }
    await write(
      catalog,
      '.sync/upstream-state.json',
      serializeUpstreamState(state),
    );
    await write(catalog, 'coverage/models-dev.json', '{"schemaVersion":2}\n');
    git(catalog, 'init', '-q', '-b', 'main');
    commit(catalog);
    const before = await readFile(join(catalog, provider), 'utf8');

    // When metadata changes first and the provider name changes on a later run.
    version = 'b';
    await write(upstream, 'README.md', 'Only upstream prose changed');
    commit(upstream);
    const unchanged = join(sandbox, 'unchanged');
    await runSync(unchanged);
    expect(await readdir(unchanged)).toEqual([]);
    await write(upstream, provider, 'schema = 2\nname = "After"\n');
    await write(
      upstream,
      'providers/example/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path fill="#fff" d="M0 0h8v8z"/></svg>',
    );
    commit(upstream);
    const changed = join(sandbox, 'changed');
    // Given the gateway times out once, the synchronizer still produces the complete patch.
    gatewayTimedOut = true;
    await runSync(changed);
    const dir = join(changed, 'sync-catalog');

    // Then only the semantic change produces a patch, and applying it preserves the comment.
    expect(await readdir(changed)).toEqual(['sync-catalog']);
    expect(await readFile(join(dir, 'safe'), 'utf8')).toBe('true\n');
    expect(git(catalog, 'status', '--porcelain')).toBe('');
    expect(await readFile(join(catalog, provider), 'utf8')).toBe(before);
    git(catalog, 'apply', '--index', join(dir, 'changes.patch'));
    expect(
      JSON.parse(
        await readFile(join(catalog, 'coverage/models-dev.json'), 'utf8'),
      ),
    ).toMatchObject({ normalization: {}, ambiguousAliases: 0 });
    const after = await readFile(join(catalog, provider), 'utf8');
    expect(after).toMatch(/^# Maintainer notes\n\n/);
    expect(parseToml(after)).toMatchObject({ name: 'After', icon: 'example' });
    expect(
      await readFile(join(catalog, 'logos/upstream/example.svg'), 'utf8'),
    ).toContain('fill="#111827"');
    expect(git(catalog, 'diff', '--cached', '--name-only').split('\n')).toEqual(
      [
        '.sync/upstream-state.json',
        'coverage/models-dev.json',
        'developers/example.toml',
        'logos/upstream/example.svg',
        provider,
      ],
    );
    commit(catalog);
    const human = after.replace('"After"', '"Human correction"');
    await write(catalog, provider, human);
    commit(catalog);
    const repeat = join(sandbox, 'repeat');
    await runSync(repeat);
    expect(await readdir(repeat)).toEqual([]);

    // When upstream also changes the maintainer's field, the proposal is isolated.
    await write(
      upstream,
      provider,
      'schema = 2\nname = "Upstream correction"\n',
    );
    commit(upstream);
    const review = join(sandbox, 'review');
    await runSync(review);

    // Then the worktree keeps the maintainer's correction and review shows all three values.
    expect(await readdir(review)).toEqual(['sync-review-provider-example']);
    const reviewDir = join(review, 'sync-review-provider-example');
    expect(await readFile(join(reviewDir, 'safe'), 'utf8')).toBe('false\n');
    expect(await readFile(join(reviewDir, 'report.md'), 'utf8')).toContain(
      'Base: "After"\n  Current: "Human correction"\n  Incoming: "Upstream correction"',
    );
    expect(await readFile(join(catalog, provider), 'utf8')).toBe(human);
    expect(await readFile(outputs, 'utf8')).toBe(
      'changed=false\nchanged=true\nchanged=false\nchanged=true\n',
    );

    // Given an LMSpeed developer update arrives while the provider is still in review.
    const statePath = '.sync/upstream-state.json';
    const readState = () => readUpstreamState(catalog);
    const previous = readState();
    version = 'c';
    const partial = join(sandbox, 'partial');
    await runSync(partial);
    // When the routine patch lands, it records the complete LMSpeed revision on its own.
    git(
      catalog,
      'apply',
      '--index',
      join(partial, 'sync-catalog/changes.patch'),
    );
    expect(readState()).toMatchObject({
      lmspeedSpecHash: 'c'.repeat(64),
      modelsDevCommit: previous.modelsDevCommit,
    });
    expect(
      await readFile(join(catalog, 'developers/example.toml'), 'utf8'),
    ).toContain('https://example.org');
    expect(await readFile(join(catalog, provider), 'utf8')).toBe(human);

    // Given an older sync already applied those same files but left the previous fingerprint.
    await write(
      catalog,
      statePath,
      serializeUpstreamState({
        ...readState(),
        lmspeedSpecHash: previous.lmspeedSpecHash,
      }),
    );
    commit(catalog);
    const catchUp = join(sandbox, 'catch-up');
    await runSync(catchUp);
    git(
      catalog,
      'apply',
      '--index',
      join(catchUp, 'sync-catalog/changes.patch'),
    );
    // Then a single baseline-only update catches up, leaving the provider proposal pending.
    expect(git(catalog, 'diff', '--cached', '--name-only')).toBe(statePath);
    expect(readState()).toMatchObject({
      lmspeedSpecHash: 'c'.repeat(64),
      modelsDevCommit: previous.modelsDevCommit,
    });
    commit(catalog);
    const settled = join(sandbox, 'settled');
    await runSync(settled);
    expect(await readdir(settled)).toEqual(['sync-review-provider-example']);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(sandbox, { recursive: true, force: true });
  }
}, 25_000);
