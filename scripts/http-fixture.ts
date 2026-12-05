import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  compileCatalogV2,
  hashText,
  loadCatalogFromDisk,
} from '../packages/core/src/index';

type Stats = Record<string, { requests: number; notModified: number }>;
type Group = {
  stats: Stats;
  pending: Set<ServerResponse>;
  waiters: Map<ServerResponse, number>;
  held: boolean;
  fault: string;
};

export function compileRepository() {
  return compileCatalogV2(
    loadCatalogFromDisk(fileURLToPath(new URL('..', import.meta.url))),
  );
}

export async function startHttpFixture() {
  const { api, models, index, providerShards, modelCards } =
    compileRepository();
  const routes = new Map<string, { body: string; etag: string }>();
  const add = (path: string, value: unknown) => {
    const body = JSON.stringify(value);
    routes.set(`/v2/${path}.json`, { body, etag: `"${hashText(body)}"` });
  };
  add('api', api);
  add('models', models);
  add('index', index);
  for (const [id, shard] of Object.entries(providerShards))
    add(`providers/${id}`, shard);
  for (const [id, card] of Object.entries(modelCards))
    add(`models/${id}`, card);

  const groups = new Map<string, Group>();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const [, prefix, ...parts] = url.pathname.split('/');
    const groupId = prefix === 'v2' ? 'default' : prefix;
    const path = prefix === 'v2' ? url.pathname : `/${parts.join('/')}`;
    let group = groups.get(groupId);
    if (!group) {
      group = {
        stats: {},
        pending: new Set(),
        waiters: new Map(),
        held: false,
        fault: '',
      };
      groups.set(groupId, group);
    }
    response.setHeader('content-type', 'application/json');
    response.setHeader('access-control-allow-origin', '*');
    response.setHeader('access-control-expose-headers', 'ETag');
    if (request.method === 'OPTIONS') {
      response.setHeader('access-control-allow-methods', 'GET, OPTIONS');
      response.setHeader('access-control-allow-headers', 'If-None-Match');
      response.writeHead(204).end();
      return;
    }
    if (path === '/__stats') {
      response.end(JSON.stringify(group.stats));
      return;
    }
    if (path === '/__wait') {
      const count = Number(url.searchParams.get('count'));
      if (group.pending.size >= count) response.end('{}');
      else {
        const waiters = group.waiters;
        waiters.set(response, count);
        response.on('close', () => waiters.delete(response));
      }
      return;
    }
    if (path === '/__control' && request.method === 'POST') {
      group.held = url.searchParams.has('hold');
      group.fault = url.searchParams.get('fault') ?? '';
      if (!group.held)
        for (const pending of group.pending) pending.emit('release');
      response.end('{}');
      return;
    }
    const route = routes.get(path);
    if (!route) {
      response.writeHead(404).end('{"error":"not_found"}');
      return;
    }
    const state = group;
    state.stats[path] ??= { requests: 0, notModified: 0 };
    const stats = state.stats[path];
    stats.requests++;
    const send = () => {
      if (state.fault === 'http') {
        response.writeHead(503).end('{}');
        return;
      }
      if (state.fault === 'json') {
        response.writeHead(200, { etag: '"bad"' }).end('{invalid');
        return;
      }
      if (state.fault === 'schema') {
        response.writeHead(200, { etag: '"bad"' }).end('{"schemaVersion":1}');
        return;
      }
      response.setHeader('etag', route.etag);
      if (request.headers['if-none-match'] === route.etag) {
        stats.notModified++;
        response.writeHead(304).end();
      } else response.end(route.body);
    };
    if (!state.held) {
      send();
      return;
    }
    state.pending.add(response);
    response.on('close', () => state.pending.delete(response));
    response.once('release', () => {
      state.pending.delete(response);
      send();
    });
    for (const [waiter, count] of state.waiters) {
      if (state.pending.size >= count) {
        state.waiters.delete(waiter);
        waiter.end('{}');
      }
    }
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No HTTP fixture listener');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

if (process.argv[1]?.endsWith('http-fixture.ts')) {
  const fixture = await startHttpFixture();
  process.stdout.write(`${fixture.baseUrl}\n`);
}
