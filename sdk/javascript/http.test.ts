// @e2e sdk-http
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHttpFixture } from '../../scripts/http-fixture';
import { Client } from './src';

let close: (() => Promise<void>) | undefined;
let root = process.env.MODEL_TEST_BASE_URL ?? '';
beforeAll(async () => {
  if (!root) {
    const fixture = await startHttpFixture();
    root = fixture.baseUrl;
    close = fixture.close;
  }
}, 15_000);
afterAll(async () => {
  await close?.();
});

const id = 'openai/gpt-5.6-sol';
const paths = [
  `/v2/models/${id}.json`,
  '/v2/providers/openai.json',
  '/v2/index.json',
  '/v2/models.json',
  '/v2/api.json',
];
const control = (base: string, mode = '') =>
  fetch(`${base}/__control?${mode}`, { method: 'POST' });
const waitForRequests = (base: string, count: number) =>
  fetch(`${base}/__wait?count=${count}`, { signal: AbortSignal.timeout(5000) });
const stats = async (base: string) => (await fetch(`${base}/__stats`)).json();

describe('user loads the real v2 catalog through HTTP', () => {
  it('user loads five independent paths and reuses ETagged data', async () => {
    // Given a fresh client and a server holding all five compiled resources.
    const base = `${root}/js-endpoints`;
    await control(base, 'hold');
    const client = new Client({ baseUrl: base });
    const load = () =>
      Promise.all([
        client.fetchModel(id),
        client.fetchProvider('openai'),
        client.fetchIndex(),
        client.fetchModels(),
        client.refresh(),
      ]);
    // When two callers load all resources before the server releases them.
    const pending = [load(), load()];
    await waitForRequests(base, 5);
    await control(base);
    const [[card, provider, index, models, catalog], repeated] =
      await Promise.all(pending);
    // Then each endpoint was requested once and the returned data is usable.
    expect(await stats(base)).toEqual(
      Object.fromEntries(
        paths.map((path) => [path, { requests: 1, notModified: 0 }]),
      ),
    );
    expect(card.name).toBe('GPT-5.6 Sol');
    expect(card.providers).toContain('openai');
    expect(provider.models['gpt-5.6-sol']).toEqual(
      catalog.getProviderModel('openai', 'gpt-5.6-sol'),
    );
    expect(index.providers.openai.modelCount).toBe(
      Object.keys(provider.models).length,
    );
    expect(models.models[id].name).toBe(card.name);
    expect(catalog.getModel(id)?.name).toBe(card.name);
    const cached = await load();
    for (const [i, value] of [
      card,
      provider,
      index,
      models,
      catalog,
    ].entries()) {
      expect(repeated[i]).toBe(value);
      expect(cached[i]).toBe(value);
    }
    expect(await stats(base)).toEqual(
      Object.fromEntries(
        paths.map((path) => [path, { requests: 2, notModified: 1 }]),
      ),
    );
    await client.fetchProvider('anthropic');
    await client.fetchModel('openai/gpt-5-mini');
    const end = await stats(base);
    expect(end['/v2/providers/anthropic.json']).toEqual({
      requests: 1,
      notModified: 0,
    });
    expect(end['/v2/models/openai/gpt-5-mini.json']).toEqual({
      requests: 1,
      notModified: 0,
    });
  }, 15_000);

  it('user recovers from failed or invalid refreshes with the previous catalog', async () => {
    // Given a successfully loaded catalog.
    const base = `${root}/js-retention`;
    const client = new Client({ baseUrl: base });
    const previous = await client.refresh();
    // When the server fails at HTTP, JSON, or version boundaries.
    for (const [mode, error] of [
      ['http', /HTTP 503/],
      ['json', SyntaxError],
      ['schema', /schemaVersion 2/],
    ] as const) {
      await control(base, `fault=${mode}`);
      await expect(client.refresh()).rejects.toThrow(error);
      // Then the last catalog remains usable and its ETag survives recovery.
      expect(client.current).toBe(previous);
    }
    await control(base);
    expect(await client.refresh()).toBe(previous);
    expect((await stats(base))['/v2/api.json']).toEqual({
      requests: 5,
      notModified: 1,
    });
    await expect(client.fetchModel('openai/nonexistent')).rejects.toThrow(
      /404/,
    );
    await expect(client.fetchModel('noncanonical')).rejects.toThrow(
      /canonical ID/,
    );
    await expect(client.fetchProvider('..')).rejects.toThrow(/path segment/);
  }, 15_000);

  it('user can cancel one subscriber or time out an unresponsive endpoint', async () => {
    // Given an endpoint that is holding its HTTP response.
    const base = `${root}/js-cancel`;
    await control(base, 'hold');
    const client = new Client({ baseUrl: base });
    const controller = new AbortController();
    const interrupted = expect(
      client.fetchModel(id, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    const continuing = client.fetchModel(id);
    // When the first subscriber cancels while the second still needs data.
    await waitForRequests(base, 1);
    controller.abort();
    await interrupted;
    await control(base);
    // Then the other subscriber receives the one shared result.
    expect((await continuing).id).toBe(id);
    expect((await stats(base))[paths[0]]).toEqual({
      requests: 1,
      notModified: 0,
    });

    await control(base, 'hold');
    const timeout = new Client({ baseUrl: base, timeoutMs: 25 });
    await expect(timeout.fetchIndex()).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    const single = new AbortController();
    const pending = expect(
      client.fetchProvider('openai', single.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await waitForRequests(base, 1);
    single.abort();
    await pending;
    await expect(client.fetchIndex(single.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await control(base);
    expect((await client.fetchProvider('openai')).id).toBe('openai');
  });
});
