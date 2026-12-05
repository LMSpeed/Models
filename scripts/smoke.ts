import { Client, type ClientOptions } from '../sdk/javascript/src';

const baseUrl = (
  process.env.MODELS_URL ??
  process.argv[2] ??
  'https://models.lmspeed.net'
).replace(/\/+$/, '');
const checked = new Map<string, string>();
const fetcher: ClientOptions['fetch'] = async (input, init) => {
  const response = await fetch(input, init);
  if (response.ok && response.url.endsWith('.json')) {
    if (response.headers.get('access-control-allow-origin') !== '*')
      throw new Error(`Missing public CORS for ${response.url}`);
    const etag = response.headers.get('etag');
    if (!etag) throw new Error(`Missing ETag for ${response.url}`);
    checked.set(response.url, etag);
  }
  return response;
};
const client = new Client({ baseUrl, fetch: fetcher });
const [catalog, models, index] = await Promise.all([
  client.refresh(),
  client.fetchModels(),
  client.fetchIndex(),
]);
const chat = Object.entries(models.models).find(
  ([, model]) => model.type === 'chat',
);
const image = Object.entries(models.models).find(
  ([, model]) => model.type === 'image',
);
const providerId = Object.keys(index.providers).find(
  (id) => index.providers[id].modelCount > 0,
);
if (!chat || !image || !providerId)
  throw new Error('Missing real catalog entries');
const [provider, chatCard, imageCard] = await Promise.all([
  client.fetchProvider(providerId),
  client.fetchModel(chat[0]),
  client.fetchModel(image[0]),
]);
if (
  chatCard.name !== chat[1].name ||
  imageCard.name !== image[1].name ||
  Object.keys(provider.models).length !== index.providers[providerId].modelCount
) {
  throw new Error('Catalog and shard identities disagree');
}
for (const [url, etag] of checked) {
  const response = await fetch(url, {
    headers: { 'If-None-Match': etag },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 304)
    throw new Error(`Conditional revalidation failed for ${url}`);
}
const alias = Object.keys(catalog.data.aliases)[0];
if (!alias || catalog.resolveModelId(alias).status !== 'resolved')
  throw new Error('Missing canonical alias resolution');
const logo = await fetch(catalog.iconUrl(chatCard.icon ?? 'default'), {
  signal: AbortSignal.timeout(30_000),
});
if (!logo.ok || !logo.headers.get('content-type')?.includes('image/svg+xml'))
  throw new Error('SVG unavailable');
const missing = await fetch(
  `${baseUrl}/v2/models/unknown/${catalog.data.buildHash}.json`,
  { signal: AbortSignal.timeout(30_000) },
);
if (missing.status !== 404) throw new Error('Unknown model did not return 404');
const html = await fetch(baseUrl, { signal: AbortSignal.timeout(30_000) });
if (!html.ok || !(await html.text()).includes('LMSpeed'))
  throw new Error('Static homepage unavailable');
process.stdout.write(
  `${JSON.stringify({
    baseUrl,
    buildHash: catalog.data.buildHash,
    models: catalog.data.counts.models,
    schemaVersion: catalog.data.schemaVersion,
  })}\n`,
);
