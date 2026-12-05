import { writeFile } from 'node:fs/promises';
import {
  canonicalJson,
  compileCatalogV2,
  hashText,
  type RepoCatalog,
  resolveProviderModel,
} from '../packages/core/src/index';

const base = {
  schema: 2,
  name: 'Contract Chat',
  type: 'chat',
  modalities: { input: ['text', 'image'], output: ['text'] },
  capabilities: {
    reasoning: { supported: true, effort: ['high'] },
    tools: { supported: true, choice: ['auto'] },
  },
  limit: { context: 32768, output: 1024, image: { max_bytes: 4096 } },
} satisfies RepoCatalog['models'][string];

const api = {
  responses: { compatibility: { reasoning_field: 'reasoning_details' } },
  'chat-completions': { sdk: { aisdk: 'none' } },
} satisfies NonNullable<
  RepoCatalog['providers'][string]['models'][string]['api']
>;
const source: RepoCatalog = {
  developers: { lab: { schema: 2, name: 'Contract Lab' } },
  models: {
    'lab/chat': base,
    'lab/image': {
      ...base,
      name: 'Contract Image',
      type: 'image',
      modalities: { input: ['text'], output: ['image'] },
    },
  },
  providers: {
    host: {
      schema: 2,
      name: 'Contract Host',
      api: 'https://example.org/api',
      npm: '@example/adapter',
      opencodeai: '@example/plugin',
      models: {
        main: {
          schema: 2,
          model: 'lab/chat',
          omit: ['limit.image.max_bytes', 'capabilities.tools.choice'],
          capabilities: { reasoning: { supported: false } },
          limit: { output: 2048 },
          api,
        },
        second: { schema: 2, model: 'lab/chat', api },
      },
    },
  },
  aliases: {
    'Alias Exact': 'lab/chat',
    'example/Shared': 'lab/chat',
    'other/Shared': 'lab/image',
    'other/Equal': 'lab/chat',
    'example/Equal': 'lab/chat',
  },
};

const compiled = compileCatalogV2(source);
const valid = compiled.api;
const host = valid.providers.host;
const entry = host.models.main;
if (!host.shared || !entry.shared?.length || !host.models.second.shared)
  throw new Error('Expected a compiler-generated shared API override');

// Exercise repeated shared fields and a local replacement of a whole shared
// field. Build expected output with the actual publisher resolver.
host.shared.push(
  { limit: { output: 8192, input: 2048 } },
  { limit: { output: 4096 } },
);
const limitRefs = [host.shared.length - 2, host.shared.length - 1];
entry.shared.push(...limitRefs);
host.models.second.shared.push(...limitRefs);
host.models.standalone = {};

valid.counts.providerModels++;

function buildHash({
  schemaVersion,
  developers,
  models,
  providers,
  aliases,
}: typeof valid) {
  return hashText(
    canonicalJson({ schemaVersion, developers, models, providers, aliases }),
  );
}

valid.buildHash = buildHash(valid);

const future = JSON.parse(JSON.stringify(valid));
const extension = { future_geometry: { layers: [{ coordinates: [1, 2, 3] }] } };
const futureId = 'lab/world-builder';
future.extensions = extension;
future.counts.models++;
future.counts.providerModels++;
future.counts.future = extension;
future.models[futureId] = {
  name: 'World Builder',
  type: '3d-world',
  status: 'quantum-preview',
  release_date: '2099-01-01',
  modalities: {
    input: ['spatial-prompt'],
    output: ['volumetric-world'],
    ...extension,
  },
  capabilities: {
    reasoning: { supported: true, effort: ['world-scale'], ...extension },
    service_tier: ['orbital-priority'],
    ...extension,
  },
  limit: { context: 100000, ...extension },
  links: [
    { type: 'world-gallery', url: 'https://example.org/gallery', ...extension },
  ],
  ...extension,
};
Object.assign(future.providers.host, extension);
future.providers.host.models.world = {
  model: futureId,
  api: {
    'world-streams': {
      compatibility: { reasoning_field: 'spatial_reasoning' },
      ...extension,
    },
  },
  cost: { text: { input: { price: 7, ...extension } }, ...extension },
};
future.aliases['example/World'] = futureId;
future.buildHash = buildHash(future);

const resolution = [
  { input: 'lab/chat', status: 'resolved', canonicalId: 'lab/chat' },
  { input: 'Alias Exact', status: 'resolved', canonicalId: 'lab/chat' },
  { input: 'alias exact', status: 'not_found', candidates: [] },
  {
    input: 'Shared',
    namespace: 'example',
    status: 'resolved',
    canonicalId: 'lab/chat',
  },
  {
    input: 'Shared',
    status: 'ambiguous',
    candidates: ['lab/chat', 'lab/image'],
  },
  { input: 'Equal', status: 'resolved', canonicalId: 'lab/chat' },
  { input: 'chat', status: 'resolved', canonicalId: 'lab/chat' },
  {
    input: 'Shared',
    namespace: 'missing',
    status: 'not_found',
    candidates: [],
  },
  { input: 'shared', status: 'not_found', candidates: [] },
];

for (const [file, data] of Object.entries({
  'valid.json': valid,
  'resolved.json': {
    main: resolveProviderModel(valid, 'host', 'main'),
    second: resolveProviderModel(valid, 'host', 'second'),
    standalone: resolveProviderModel(valid, 'host', 'standalone'),
  },
  'resolution.json': resolution,
  'future-compatible.json': future,
})) {
  await writeFile(
    new URL(`../fixtures/contracts/${file}`, import.meta.url),
    `${JSON.stringify(data, null, 2)}\n`,
  );
}
