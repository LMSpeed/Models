import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { NormalizedCatalog } from './src';
import { Catalog, resolveProviderModel } from './src';

function fixture(name: string): string {
  return readFileSync(
    new URL(`../../fixtures/contracts/${name}.json`, import.meta.url),
    'utf8',
  );
}

describe('user can use a full v2 catalog offline', () => {
  it('user resolves exact, scoped and ambiguous names with case sensitivity', () => {
    // Given a catalog with shared alias names in two namespaces.
    const catalog = Catalog.fromJson(
      fixture('valid'),
      'https://example.org/catalog/',
    );
    const cases = JSON.parse(fixture('resolution'));
    for (const { input, namespace, ...expected } of cases) {
      // When the user supplies a name with or without a namespace.
      const result = catalog.resolveModelId(input, namespace);
      // Then the catalog returns the expected identity or ambiguity.
      expect(result).toEqual(expected);
    }
    expect(catalog.getModel('Shared')).toBeUndefined();
    expect(catalog.getModel('Shared', 'example')?.name).toBe('Contract Chat');
    expect(catalog.getModel('toString')).toBeUndefined();
    expect(catalog.getProvider('__proto__')).toBeUndefined();
    expect(catalog.getProviderModel('host', 'constructor')).toBeUndefined();
    expect(
      catalog
        .filterModels({
          type: 'image',
          input: 'text',
          output: 'image',
          developerId: 'lab',
        })
        .map((model) => model.name),
    ).toEqual(['Contract Image']);
    expect(catalog.filterModels({ status: 'missing' })).toEqual([]);
    expect(catalog.iconUrl('default')).toBe(
      'https://example.org/catalog/v2/logos/default.svg',
    );
  });

  it('user sees the same provider inheritance as the compiler', () => {
    // Given a normalized catalog with shared fields, overrides and exclusions.
    const raw = fixture('valid');
    const catalog = Catalog.fromJson(raw);
    // When the user reads both listings from the provider.
    const provider = catalog.getProvider('host');
    // Then both match the compiler, including its protocol defaults.
    expect(provider?.name).toBe('Contract Host');
    expect(provider?.models).toEqual(JSON.parse(fixture('resolved')));
    expect(catalog.getModel('lab/chat')?.limit?.image).toEqual({
      max_bytes: 4096,
    });
    expect(
      resolveProviderModel(catalog.data, 'missing', 'main'),
    ).toBeUndefined();
    const invalid: NormalizedCatalog = JSON.parse(raw);
    invalid.providers.host.models.main.shared = [100];
    expect(() => Catalog.fromJson(invalid)).toThrow(/Invalid shared override/);
  });

  it('user reads future model kinds, enum values and nested extensions', () => {
    // Given a v2 catalog produced after this SDK.
    const catalog = Catalog.fromJson(fixture('future-compatible'));
    // When the user opens the new world model and its hosted API.
    const model = catalog.getModel('World', 'example');
    const hosted = catalog.getProviderModel('host', 'world');
    // Then future strings and extension fields are available.
    expect(model?.release_date).toBe('2099-01-01');
    expect(model?.type).toBe('3d-world');
    expect(model?.status).toBe('quantum-preview');
    expect(model?.modalities?.output).toEqual(['volumetric-world']);
    expect(model?.capabilities?.service_tier).toEqual(['orbital-priority']);
    expect(model?.capabilities?.reasoning?.effort).toEqual(['world-scale']);
    expect(model?.links?.[0].type).toBe('world-gallery');
    expect(hosted?.api?.['world-streams'].compatibility?.reasoning_field).toBe(
      'spatial_reasoning',
    );
    expect(hosted?.recommended_api).toBe('world-streams');
    const extension = { layers: [{ coordinates: [1, 2, 3] }] };
    expect(model?.future_geometry).toEqual(extension);
    expect(model?.capabilities?.future_geometry).toEqual(extension);
    expect(model?.limit?.future_geometry).toEqual(extension);
    expect(hosted?.cost?.future_geometry).toEqual(extension);
    expect(catalog.getProvider('host')?.future_geometry).toEqual(extension);
    expect(catalog.data.extensions).toEqual({ future_geometry: extension });
  });

  it('user gets an error for malformed JSON and unsupported catalog skeletons', () => {
    // Given a malformed document, an older schema, and missing catalog maps.
    const documents = [
      '{',
      'null',
      '{"schemaVersion":1}',
      '{"schemaVersion":2,"models":[]}',
    ];
    // When the user loads each file.
    // Then none is accepted as a v2 catalog.
    for (const raw of documents) expect(() => Catalog.fromJson(raw)).toThrow();
  });
});
