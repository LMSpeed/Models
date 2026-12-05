import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { artifacts, deploymentMetadata } from '../packages/publish/src/index';
import { awaitDeployment, verifyPublishedCatalog } from './deployment';

async function withServer(
  server: Server,
  verify: (base: string) => Promise<void>,
) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await verify(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

it('user verifies a new static domain after its registered artifact becomes reachable', async () => {
  // Given Cloudflare's verified missing-file 404 and deployment.json contracts while a new domain is being registered.
  const expected = {
    commit: 'a'.repeat(40),
    schemaVersion: 2,
    buildHash: 'b'.repeat(64),
    counts: { developers: 1, models: 2, providers: 3, providerModels: 4 },
    builtAt: '2026-12-05T00:00:00.000Z',
  } as const;
  let registered = false;
  const server = createServer((request, response) => {
    if (request.url !== '/deployment.json') {
      response.writeHead(404).end();
      return;
    }
    if (!registered) {
      registered = true;
      response.writeHead(404).end();
    } else
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(expected));
  });
  await withServer(server, async (base) => {
    // When deployment waits through that propagation boundary using an isolated HTTP service.
    const actual = await awaitDeployment(base, expected, { retryDelayMs: 0 });
    // Then publication verifies the exact artifact and rejects a build that never arrives.
    expect(actual).toEqual(expected);
    await expect(
      awaitDeployment(
        base,
        { ...expected, buildHash: 'c'.repeat(64) },
        { retryDelayMs: 0 },
      ),
    ).rejects.toThrow('Static artifact unavailable after 3 attempts');
  });
});

it('user verifies a published catalog and detects a partial or stale rollout', async () => {
  // Given a local static host with the same emitted shard, index, card, icon and HTTP behavior checked against Wrangler in the site suite.
  const expected = deploymentMetadata('a'.repeat(40));
  const indexPath = '/v2/index.json';
  const shardPath = '/v2/providers/openai.json';
  const modelPath = '/v2/models/openai/gpt-5.json';
  const iconPath = '/v2/logos/openai.svg';
  const files = new Map([
    [indexPath, JSON.stringify(artifacts.index)],
    [shardPath, JSON.stringify(artifacts.providerShards.openai)],
    [modelPath, JSON.stringify(artifacts.modelCards['openai/gpt-5'])],
    [iconPath, artifacts.logos.openai],
    ['/', '<a href="/v2/api.json">API v2</a>'],
  ]);
  let publicCors = true;
  let conditional = true;
  const etag = '"static-shard"';
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    const file = files.get(path);
    if (file === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader(
      'content-type',
      path === iconPath ? 'image/svg+xml' : 'application/json',
    );
    if (publicCors) response.setHeader('access-control-allow-origin', '*');
    response.setHeader('etag', etag);
    if (conditional && request.headers['if-none-match'] === etag)
      response.writeHead(304).end();
    else response.end(file);
  });
  await withServer(server, async (base) => {
    // When publication checks the live assets and the same host subsequently serves mismatched or missing files.
    await verifyPublishedCatalog(base, expected);
    const cases = [
      [
        shardPath,
        '{"id":"openai","models":{}}',
        'Provider shard does not match',
      ],
      [
        modelPath,
        '{"id":"openai/gpt-5","providers":[]}',
        'identities do not match',
      ],
      [iconPath, '<html>Not found</html>', 'Published logo is unavailable'],
      ['/', '<h1>Stale home page</h1>', 'homepage does not link'],
    ] as const;
    // Then mismatched content, missing files and stale cache behavior are each reported as a failed rollout.
    for (const [path, content, message] of cases) {
      const original = files.get(path) ?? '';
      files.set(path, content);
      await expect(verifyPublishedCatalog(base, expected)).rejects.toThrow(
        message,
      );
      files.set(path, original);
    }
    files.delete(modelPath);
    await expect(verifyPublishedCatalog(base, expected)).rejects.toThrow(
      'HTTP 404',
    );
    files.set(modelPath, JSON.stringify(artifacts.modelCards['openai/gpt-5']));
    publicCors = false;
    await expect(verifyPublishedCatalog(base, expected)).rejects.toThrow(
      'Missing public CORS',
    );
    publicCors = true;
    conditional = false;
    await expect(verifyPublishedCatalog(base, expected)).rejects.toThrow(
      'conditional revalidation failed',
    );
  });
});
