import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as core from './index';

const model = {
  schema: 2 as const,
  name: 'Example 1',
  type: 'chat' as const,
  modalities: { input: ['text', 'image/png'], output: ['text'] },
  capabilities: {
    reasoning: { supported: true as const, effort: ['low' as const] },
  },
  limit: { context: 8192, output: 2048, image: { max_bytes: 1000 } },
};

test('user validates catalog fields and rejects invalid data at the source', () => {
  // Given a canonical model and metadata with an installed LobeHub icon.
  const developer = { schema: 2, name: 'OpenAI', icon: 'openai' };
  // When the contributor validates both valid and invalid TOML values.
  const results = [
    core.modelSchema.safeParse(model).success,
    core.developerSchema.safeParse(developer).success,
    core.developerSchema.safeParse({ ...developer, icon: 'unavailable-icon' })
      .success,
    core.developerSchema.safeParse({
      ...developer,
      website: 'https://example.com/中文',
    }).success,
    core.modelSchema.safeParse({ ...model, schema: 1 }).success,
    core.modelSchema.safeParse({ ...model, limit: { image: { max_bytes: 0 } } })
      .success,
    core.modelSchema.safeParse({ ...model, limit: { context: 0 } }).success,
    core.modelSchema.safeParse({
      ...model,
      sources: [{ url: 'https://example.com', observedAt: 'now' }],
    }).success,
  ];
  // Then only the valid v2 files are accepted.
  expect(results).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});

test('user normalizes international URLs and gets portable paths for provider IDs', () => {
  // Given international URLs and provider IDs that differ only in punctuation or case.
  const ids = [
    'org/model:free',
    'org/model--free',
    'Org/model:free',
    'con/model',
    'path//../model',
  ];
  const invalid = [
    'a:b',
    'a*b',
    'a?b',
    'a b',
    'Upper',
    'con',
    'com8.json',
    'foo.',
    '..',
  ];
  // When the contributor normalizes the inputs.
  const paths = ids.map(core.toSafeModelRelPath);
  // Then paths are unique, stable and portable, and URLs retain their encoded paths.
  expect(paths).toEqual(ids.map(core.toSafeModelRelPath));
  expect(new Set(paths).size).toBe(ids.length);
  expect(
    paths.every((path) => path.split('/').every(core.isSafePathSegment)),
  ).toBe(true);
  expect(invalid.filter(core.isSafePathSegment)).toEqual([]);
  expect(core.normalizeAsciiUrl('https://example.com/中文')).toBe(
    'https://example.com/%E4%B8%AD%E6%96%87',
  );
  expect(
    [
      'https://example.com/%xy',
      ' https://example.com',
      'https://example.com/a b',
      'https:/example.com',
      'https://example.com/a\\b',
    ].filter(core.strictAsciiUrl),
  ).toEqual([]);
});

test('user updates readable TOML while keeping the file header', () => {
  // Given a real TOML file with adjacent header comments.
  const root = mkdtempSync(join(tmpdir(), 'lmspeed-core-test-'));
  const path = join(root, 'model.toml');
  try {
    core.writeToml(
      path,
      model,
      '# Reviewed by a maintainer\n\n# Keep this note\n',
    );
    // When the maintainer updates the model and reads the TOML back.
    const updated = {
      ...model,
      name: 'Example 2',
      sources: [{ url: 'https://example.com/source' }],
    };
    core.writeToml(path, updated);
    const text = readFileSync(path, 'utf8');
    // Then the header and structured data round-trip and the source is readable.
    expect(
      text.startsWith('# Reviewed by a maintainer\n\n# Keep this note\n'),
    ).toBe(true);
    expect(text).toContain('[[sources]]\n');
    expect(core.readToml(path, core.modelSchema)).toEqual(updated);
    expect(core.serializeToml(updated)).toBe(
      core.serializeToml({
        sources: updated.sources,
        ...model,
        name: updated.name,
      }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('user loads normalized listings and self-contained shards with identical inheritance', () => {
  // Given a canonical model and two provider listings with targeted overrides.
  const catalog: core.RepoCatalog = {
    developers: { example: { schema: 2, name: 'Example', icon: 'openai' } },
    models: { 'example/model': model },
    providers: {
      host: {
        schema: 2,
        name: 'Host',
        models: {
          'org/model:free': {
            schema: 2,
            model: 'example/model',
            capabilities: { reasoning: { supported: false } },
            limit: { output: 1024 },
            cost: { text: { input: { price: 0 } } },
          },
          paid: { schema: 2, model: 'example/model' },
        },
      },
    },
    aliases: { old: 'example/model' },
  };
  // When the catalog is compiled and a normalized listing is resolved.
  const compiled = core.compileCatalogV2(catalog);
  const resolved = core.resolveProviderModel(
    compiled.api,
    'host',
    'org/model:free',
  );
  // Then the normalized listing is sparse and the shard has all inherited fields.
  expect(compiled.api.providers.host?.models['org/model:free']).toEqual({
    model: 'example/model',
    capabilities: { reasoning: { supported: false } },
    limit: { output: 1024 },
    cost: { text: { input: { price: 0 } } },
  });
  expect(resolved).toMatchObject({
    name: 'Example 1',
    type: 'chat',
    capabilities: { reasoning: { supported: false } },
    limit: { context: 8192, output: 1024 },
  });
  expect(resolved?.capabilities?.reasoning).toEqual({ supported: false });
  expect(compiled.providerShards.host?.models['org/model:free']).toEqual(
    resolved,
  );
  expect(compiled.modelCards['example/model']?.providers).toEqual(['host']);
  expect(compiled.index.providers.host?.modelCount).toBe(2);
});

test('user loads nested listings using their exact API model IDs', () => {
  // Given real TOML, a mapping to an installed icon, and a nested listing.
  const root = mkdtempSync(join(tmpdir(), 'lmspeed-core-test-'));
  const apiId = 'Org/Model:Free';
  const path = `providers/host/models/${core.toSafeModelRelPath(apiId)}.toml`;
  try {
    core.writeToml(join(root, 'developers/example.toml'), {
      schema: 2,
      name: 'Example',
    });
    core.writeToml(join(root, 'models/example/model.toml'), model);
    core.writeToml(join(root, 'providers/host/provider.toml'), {
      schema: 2,
      name: 'Host',
    });
    core.writeToml(join(root, path), {
      schema: 2,
      model: 'example/model',
      provider_model_id: apiId,
    });
    core.writeToml(join(root, 'aliases.toml'), {
      'namespace/Old': 'example/model',
    });
    mkdirSync(join(root, 'logos'));
    const mappingPath = join(root, 'logos/mapping.json');
    writeFileSync(
      mappingPath,
      JSON.stringify({ developers: { example: 'openai' } }),
    );
    // When the consumer loads and compiles the catalog from disk.
    const compiled = core.compileCatalogV2(core.loadCatalogFromDisk(root));
    // Then the precise API ID and alias survive, and the model inherits its icon.
    expect(compiled.api.providers.host?.models).toEqual({
      [apiId]: { model: 'example/model' },
    });
    expect(compiled.api.aliases).toEqual({ 'namespace/Old': 'example/model' });
    expect(compiled.modelCards['example/model']).toMatchObject({
      icon: 'openai',
      providers: ['host'],
    });

    // When a proposed change introduces invalid references or paths.
    const duplicate = join(root, 'providers/host/models/duplicate.toml');
    core.writeToml(duplicate, {
      schema: 2,
      model: 'example/model',
      provider_model_id: apiId,
    });
    // Then each invalid catalog is rejected at the file or reference responsible.
    expect(() => core.loadCatalogFromDisk(root)).toThrow(
      'Duplicate provider model ID',
    );
    rmSync(duplicate);
    core.writeToml(join(root, path), { schema: 2, model: 'example/missing' });
    expect(() => core.loadCatalogFromDisk(root)).toThrow(
      'unknown canonical model',
    );
    core.writeToml(join(root, path), {
      schema: 2,
      model: 'example/model',
      provider_model_id: apiId,
    });
    core.writeToml(join(root, 'aliases.toml'), { wrong: 'example/missing' });
    expect(() => core.loadCatalogFromDisk(root)).toThrow(
      'Alias wrong references unknown model',
    );
    core.writeToml(join(root, 'aliases.toml'), {});
    writeFileSync(
      mappingPath,
      JSON.stringify({ families: { sample: 'unavailable-icon' } }),
    );
    expect(() => core.loadCatalogFromDisk(root)).toThrow('families');
    core.writeToml(join(root, 'models/example/Unsafe.toml'), model);
    expect(() => core.loadCatalogFromDisk(root)).toThrow(
      'Windows-unsafe path segment',
    );
    rmSync(join(root, 'models/example/Unsafe.toml'));
    rmSync(join(root, 'developers/example.toml'));
    expect(() => core.loadCatalogFromDisk(root)).toThrow('Unknown developer');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('user resolves shared host configuration and model-specific exclusions without losing API behavior', () => {
  // Given several listings with identical protocol details and a host-specific output limit.
  const api = {
    'chat-completions': {
      compatibility: { max_tokens_field: 'max_completion_tokens' as const },
    },
  };
  const catalog: core.RepoCatalog = {
    developers: { example: { schema: 2, name: 'Example' } },
    models: { 'example/model': model },
    providers: {
      host: {
        schema: 2,
        name: 'Host',
        api: 'https://example.com/v1',
        npm: '@ai-sdk/openai',
        opencodeai: '@opencode/ai/providers/openai/chat',
        models: {
          alpha: {
            schema: 2,
            model: 'example/model',
            api,
            omit: ['limit.image.max_bytes', 'capabilities.reasoning.effort'],
          },
          beta: {
            schema: 2,
            model: 'example/model',
            api,
            modalities: { ...model.modalities, output: ['image/png'] },
          },
          gamma: { schema: 2, model: 'example/model', api },
          standalone: {
            schema: 2,
            name: 'Standalone',
            type: 'embedding',
            api: { embeddings: { sdk: { aisdk: 'none' } } },
          },
        },
      },
    },
    aliases: {},
  };
  // When the normalized catalog and its provider shard are compiled.
  const compiled = core.compileCatalogV2(catalog);
  const provider = compiled.api.providers.host;
  const shard = compiled.providerShards.host;
  const index = compiled.index.providers.host;
  // Then repeating fields share storage and all consumers see the preserved overrides.
  expect(provider?.shared).toEqual([{ api }]);
  expect(provider?.models.beta).toEqual({
    model: 'example/model',
    modalities: { output: ['image/png'] },
    shared: [0],
  });
  expect(shard?.models.alpha?.limit).toEqual({ context: 8192, output: 2048 });
  expect(shard?.models.alpha?.capabilities?.reasoning).toEqual({
    supported: true,
  });
  expect(shard?.models.beta?.modalities).toEqual({
    input: ['text', 'image/png'],
    output: ['image/png'],
  });
  expect(shard?.models.beta?.api?.['chat-completions']).toEqual({
    base_url: 'https://example.com/v1',
    compatibility: { max_tokens_field: 'max_completion_tokens' },
    sdk: {
      aisdk: '@ai-sdk/openai',
      opencodeai: '@opencode/ai/providers/openai/chat',
    },
  });
  expect(shard?.models.standalone?.api?.embeddings).toEqual({
    base_url: 'https://example.com/v1',
  });
  expect(
    core.resolveProviderModel(compiled.api, 'host', 'unknown'),
  ).toBeUndefined();
  const body = JSON.stringify(shard);
  expect(index).toMatchObject({
    hash: core.hashText(body),
    bytes: Buffer.byteLength(body),
    modelCount: 4,
    types: ['chat', 'embedding'],
  });
  expect(core.normalizedCatalogSchema.parse(compiled.api)).toEqual(
    compiled.api,
  );
  expect(core.exportV2JsonSchema()).toMatchObject({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: expect.arrayContaining(['schemaVersion', 'providers', 'models']),
    $defs: { modelFile: { type: 'object' } },
  });
});

test('user records itemized pricing and distinguishes endpoint templates from literal URLs', () => {
  // Given a provider endpoint template and a listing with cache and batch prices.
  const endpoint = `https://\${REGION}.example.com/v1`;
  const listing = {
    schema: 2,
    model: 'example/model',
    api: { responses: { base_url: endpoint } },
    recommended_api: 'responses',
    capabilities: {
      batch: true,
      cache: {
        explicit: { ttl: ['5m', '1h'], targets: ['tools'], max_breakpoints: 4 },
      },
    },
    cost: {
      text: {
        input: { price: 3, cache: { read: 0.3, write: { '5m': 3.75 } } },
      },
      web_search: { price: 10 },
      multipliers: [
        {
          when: {
            all: [{ batch: { equals: true } }, { context: { lte: 8000 } }],
          },
          factor: { text: 0.5 },
        },
      ],
    },
  };
  // When the contributor validates the listing, its provider endpoint, and invalid variants.
  expect(core.providerModelSchema.parse(listing)).toEqual(listing);
  expect(
    core.providerSchema.parse({ schema: 2, name: 'Host', api: endpoint }).api,
  ).toBe(endpoint);
  // Then the placeholder is valid only in API fields, and invalid recommendations and negative prices fail.
  expect(core.strictAsciiUrl(endpoint)).toBe(false);
  expect(
    core.providerSchema.safeParse({
      schema: 2,
      name: 'Host',
      website: endpoint,
    }).success,
  ).toBe(false);
  expect(
    core.providerSchema.safeParse({
      schema: 2,
      name: 'Host',
      api: `https://\${region}.example.com`,
    }).success,
  ).toBe(false);
  expect(
    core.providerModelSchema.safeParse({
      ...listing,
      recommended_api: 'messages',
    }).success,
  ).toBe(false);
  expect(
    core.providerModelSchema.safeParse({
      ...listing,
      cost: { web_search: { price: -1 } },
    }).success,
  ).toBe(false);
});

test('user gets the most specific family logo when a model uses a suffixed family', () => {
  // Given a catalog with both product-family and developer logos.
  const families = [
    'claude-sonnet',
    'gemini-flash',
    'nova-lite',
    'mimo-pro',
    'ling-flash',
  ];
  const models: core.RepoCatalog['models'] = {
    'openai/example-premium': {
      ...model,
      family: 'claude-sonnet-premium-2',
    },
  };
  for (const family of families) {
    models[`openai/example-${family}`] = { ...model, family };
  }
  const catalog: core.RepoCatalog = {
    developers: { openai: { schema: 2, name: 'OpenAI', icon: 'openai' } },
    models,
    providers: {},
    aliases: {},
    logoMapping: {
      families: {
        claude: 'claude',
        'claude-sonnet-premium': 'anthropic',
        gemini: 'gemini',
        nova: 'nova',
        mimo: 'xiaomimimo',
        ling: 'ling',
      },
    },
  };
  // When the consumer reads the compiled model catalog.
  const { api } = core.compileCatalogV2(catalog);
  // Then family prefixes outrank the developer logo and the longest prefix wins.
  expect(
    families.map((family) => api.models[`openai/example-${family}`].icon),
  ).toEqual(['claude', 'gemini', 'nova', 'xiaomimimo', 'ling']);
  expect(api.models['openai/example-premium'].icon).toBe('anthropic');
});
