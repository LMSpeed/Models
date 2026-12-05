import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { RepoCatalog } from './catalog';
import {
  aliasesSchema,
  canonicalModelIdSchema,
  developerSchema,
  type ModelTypeV2,
  modelSchema,
  type ProviderModelOverridesV2,
  providerModelOverridesSchema,
  providerModelSchema,
  providerSchema,
  safeSegmentSchema,
} from './schema';
import { canonicalJson, isRecord } from './toml';
import { SCHEMA_VERSION } from './validation';

const developer = developerSchema.omit({ schema: true });
const model = modelSchema.omit({ schema: true });
const provider = providerSchema.omit({ schema: true });
const sharedOverride = providerModelOverridesSchema.omit({
  model: true,
  omit: true,
});
export const normalizedProviderModelSchema =
  providerModelOverridesSchema.extend({
    shared: z.array(z.int().nonnegative()).optional(),
  });
const normalizedProvider = provider.extend({
  shared: z.array(sharedOverride).optional(),
  models: z.record(z.string().min(1), normalizedProviderModelSchema),
});
const counts = z.strictObject({
  developers: z.int().nonnegative(),
  models: z.int().nonnegative(),
});

export const modelsCatalogSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  buildHash: z.string().regex(/^[a-f0-9]{64}$/),
  counts,
  developers: z.record(safeSegmentSchema, developer),
  models: z.record(canonicalModelIdSchema, model),
  aliases: aliasesSchema,
});
export const normalizedCatalogSchema = modelsCatalogSchema.extend({
  counts: counts.extend({
    providers: z.int().nonnegative(),
    providerModels: z.int().nonnegative(),
  }),
  providers: z.record(safeSegmentSchema, normalizedProvider),
});
export type ModelsCatalogV2 = z.infer<typeof modelsCatalogSchema>;
export type NormalizedCatalogV2 = z.infer<typeof normalizedCatalogSchema>;
export type NormalizedProviderModelV2 = z.infer<
  typeof normalizedProviderModelSchema
>;
type CanonicalModel = z.infer<typeof model>;
type Provider = z.infer<typeof provider>;
type ResolvedProviderModelV2 = Omit<
  NormalizedProviderModelV2,
  'omit' | 'name' | 'type' | 'shared'
> &
  Partial<Omit<CanonicalModel, 'name' | 'type'>> &
  Pick<CanonicalModel, 'name' | 'type'> & { id: string };

export type { ResolvedProviderModelV2 };
export type ResolvedProviderV2 = Provider & {
  id: string;
  models: Record<string, ResolvedProviderModelV2>;
};
export type ResolvedModelV2 = CanonicalModel & {
  id: string;
  providers: string[];
};
export interface ProviderIndexEntryV2 {
  id: string;
  name: string;
  icon: string;
  doc?: string;
  website?: string;
  hash: string;
  bytes: number;
  modelCount: number;
  types: ModelTypeV2[];
}
export interface ProviderIndexV2 {
  schemaVersion: typeof SCHEMA_VERSION;
  buildHash: string;
  providers: Record<string, ProviderIndexEntryV2>;
}

function own<T>(values: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}
function sortedEntries<T>(values: Record<string, T>): [string, T][] {
  return Object.keys(values)
    .sort()
    .map((key) => [key, values[key]]);
}
export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function mergeRecord(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const values = new Map(Object.entries(base));
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const previous = values.get(key);
    values.set(
      key,
      isRecord(previous) &&
        isRecord(value) &&
        (value.supported === undefined ||
          previous.supported === value.supported) &&
        (value.type === undefined || previous.type === value.type)
        ? mergeRecord(previous, value)
        : value,
    );
  }
  return Object.fromEntries(values);
}
function omitAtPath(
  record: Record<string, unknown>,
  [key, ...rest]: string[],
): Record<string, unknown> {
  if (!key || !Object.hasOwn(record, key)) return record;
  const { [key]: value, ...other } = record;
  if (!rest.length) return other;
  if (!isRecord(value)) return record;
  const child = omitAtPath(value, rest);
  return Object.keys(child).length ? { ...other, [key]: child } : other;
}

export function resolveProviderModel(
  catalog: Pick<NormalizedCatalogV2, 'models' | 'providers'>,
  providerId: string,
  providerModelId: string,
): ResolvedProviderModelV2 | undefined {
  const provider = own(catalog.providers, providerId);
  const entry = provider && own(provider.models, providerModelId);
  if (!provider || !entry) return undefined;

  const base = entry.model ? own(catalog.models, entry.model) : undefined;
  const { schema: _schema, ...canonical } = (base ?? {}) as Partial<
    RepoCatalog['models'][string]
  >;
  const {
    schema: _entrySchema,
    provider_model_id: _externalId,
    omit,
    shared,
    ...local
  } = entry as z.infer<typeof normalizedProviderModelSchema> & {
    schema?: number;
    provider_model_id?: string;
  };

  const overrides: ProviderModelOverridesV2 = {};
  const sharedOverrides = provider.shared;
  for (const ref of shared ?? []) {
    const value = sharedOverrides?.[ref];
    if (!value)
      throw new Error(
        `Invalid shared override ${ref} for ${providerId}/${providerModelId}`,
      );
    Object.assign(overrides, value);
  }
  Object.assign(overrides, local);
  const inherited = (omit ?? []).reduce(
    (fields, path) => omitAtPath(fields, path.split('.')),
    canonical,
  );
  const merged = mergeRecord(inherited, overrides);
  const result = {
    ...merged,
    id: providerModelId,
    name: overrides.name ?? base?.name ?? providerModelId,
    type: overrides.type ?? base?.type ?? 'chat',
  } as ResolvedProviderModelV2;
  if (result.api) {
    result.api = Object.fromEntries(
      Object.entries(result.api).map(([protocol, api]) => {
        const aisdk = api.sdk?.aisdk ?? provider.npm;
        const opencodeai =
          api.sdk?.opencodeai ??
          (aisdk === provider.npm ? provider.opencodeai : undefined);
        const base_url = api.base_url ?? provider.api;
        const sdk = {
          ...(aisdk && aisdk !== 'none' ? { aisdk } : {}),
          ...(opencodeai && opencodeai !== 'none' ? { opencodeai } : {}),
        };
        const { sdk: _sdk, ...fields } = api;
        return [
          protocol,
          {
            ...fields,
            ...(base_url !== undefined ? { base_url } : {}),
            ...(Object.keys(sdk).length ? { sdk } : {}),
          },
        ];
      }),
    );
    result.recommended_api ??= Object.keys(
      result.api,
    )[0] as ResolvedProviderModelV2['recommended_api'];
  }
  return result;
}

function differentFields(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(override).flatMap(([key, value]) => {
      const previous = own(base, key);
      if (
        value === undefined ||
        canonicalJson(value) === canonicalJson(previous)
      )
        return [];
      // Leave tagged objects whole when they differ so support tags remain explicit.
      if (
        isRecord(value) &&
        isRecord(previous) &&
        !Object.hasOwn(value, 'supported')
      ) {
        const nested = differentFields(previous, value);
        return Object.keys(nested).length ? [[key, nested]] : [];
      }
      return [[key, value]];
    }),
  );
}

// A provider's repeated override values are stored once. Model entries hold
// indices into this provider's table. Each entry in the table has a single
// field, giving clients bounded lookup work and keeping independent overrides
// composable. Self-contained shards resolve all these references.
function shareProviderOverrides(
  models: Record<string, Record<string, unknown>>,
) {
  const byValue = new Map<
    string,
    { key: string; value: unknown; ids: string[] }
  >();
  for (const [id, model] of sortedEntries(models)) {
    for (const [key, value] of sortedEntries(model)) {
      if (key === 'model' || key === 'omit') continue;
      const signature = canonicalJson({ [key]: value });
      const group = byValue.get(signature) ?? { key, value, ids: [] };
      group.ids.push(id);
      byValue.set(signature, group);
    }
  }
  const shared: z.infer<typeof sharedOverride>[] = [];
  const references = new Map<string, number[]>();
  const packed = structuredClone(models);
  for (const [signature, { key, value, ids }] of byValue) {
    const bytes = Buffer.byteLength(signature);
    const ref = shared.length;
    const width = String(ref).length;
    const referenceBytes = ids.reduce(
      (total, id) => total + width + (references.has(id) ? 1 : 12),
      0,
    );
    if (ids.length < 2 || bytes * (ids.length - 1) <= referenceBytes + 2)
      continue;
    shared.push({ [key]: value });
    for (const id of ids) {
      const refs = references.get(id) ?? [];
      refs.push(ref);
      references.set(id, refs);
      delete packed[id][key];
    }
  }
  for (const [id, refs] of references) packed[id].shared = refs;
  return shared.length
    ? {
        models: packed as Record<
          string,
          z.infer<typeof normalizedProviderModelSchema>
        >,
        shared,
      }
    : {
        models: models as Record<
          string,
          z.infer<typeof normalizedProviderModelSchema>
        >,
      };
}

export function compileCatalogV2(catalog: RepoCatalog) {
  const families = catalog.logoMapping?.families ?? {};
  const familyPrefixes = Object.keys(families).sort(
    (a, b) => b.length - a.length,
  );
  function familyIcon(family: string) {
    const exact = own(families, family);
    const prefix = exact
      ? undefined
      : familyPrefixes.find((key) => family.startsWith(`${key}-`));
    return exact ?? (prefix === undefined ? undefined : families[prefix]);
  }
  const developers = Object.fromEntries(
    sortedEntries(catalog.developers).map(([id, { schema: _, ...value }]) => {
      const icon = value.icon ?? own(catalog.logoMapping?.developers ?? {}, id);
      return [id, { ...value, ...(icon ? { icon } : {}) }];
    }),
  );
  const models = Object.fromEntries(
    sortedEntries(catalog.models).map(([id, { schema: _, ...value }]) => {
      const icon =
        value.icon ??
        own(catalog.logoMapping?.models ?? {}, id) ??
        familyIcon(value.family ?? '') ??
        own(developers, id.split('/')[0])?.icon;
      return [id, { ...value, ...(icon ? { icon } : {}) }];
    }),
  );
  const aliases = Object.fromEntries(sortedEntries(catalog.aliases));
  let providerModels = 0;
  const providers: NormalizedCatalogV2['providers'] = Object.fromEntries(
    sortedEntries(catalog.providers).map(
      ([id, { schema: _, models: entries, ...value }]) => {
        const modelsById = Object.fromEntries(
          sortedEntries(entries).map(([modelId, entry]) => {
            providerModels++;
            const {
              schema: _,
              provider_model_id: _externalId,
              ...fields
            } = entry;
            const base = entry.model ? own(models, entry.model) : undefined;
            const inherited = (entry.omit ?? []).reduce(
              (fields, path) => omitAtPath(fields, path.split('.')),
              base ?? {},
            );
            return [modelId, differentFields(inherited, fields)];
          }),
        );
        return [id, { ...value, ...shareProviderOverrides(modelsById) }];
      },
    ),
  );
  const schemaVersion = SCHEMA_VERSION;
  const buildHash = hashText(
    canonicalJson({ schemaVersion, developers, models, providers, aliases }),
  );
  const modelCounts = {
    developers: Object.keys(developers).length,
    models: Object.keys(models).length,
  };
  const api: NormalizedCatalogV2 = {
    schemaVersion,
    buildHash,
    counts: {
      ...modelCounts,
      providers: Object.keys(providers).length,
      providerModels,
    },
    developers,
    models,
    providers,
    aliases,
  };
  const modelsCatalog: ModelsCatalogV2 = {
    schemaVersion,
    buildHash,
    counts: modelCounts,
    developers,
    models,
    aliases,
  };
  const modelProviders = new Map<string, Set<string>>();
  const providerIndex: Record<string, ProviderIndexEntryV2> =
    Object.create(null);
  const providerShards = Object.fromEntries(
    sortedEntries(providers).map(
      ([id, { models, shared: _shared, ...provider }]) => {
        const types = new Set<ModelTypeV2>();
        const entries = Object.fromEntries(
          Object.keys(models).map((modelId) => {
            const resolved = resolveProviderModel(api, id, modelId);
            if (!resolved) throw new Error(`Cannot resolve ${id}/${modelId}`);
            types.add(resolved.type);
            if (resolved.model) {
              const hosts =
                modelProviders.get(resolved.model) ?? new Set<string>();
              hosts.add(id);
              modelProviders.set(resolved.model, hosts);
            }
            return [modelId, resolved];
          }),
        );
        const shard: ResolvedProviderV2 = { id, ...provider, models: entries };
        const json = JSON.stringify(shard);
        providerIndex[id] = {
          id,
          name: provider.name,
          icon: provider.icon ?? 'default',
          doc: provider.doc,
          website: provider.website,
          hash: hashText(json),
          bytes: Buffer.byteLength(json),
          modelCount: Object.keys(entries).length,
          types: [...types].sort(),
        };
        return [id, shard];
      },
    ),
  );
  const index: ProviderIndexV2 = {
    schemaVersion,
    buildHash,
    providers: providerIndex,
  };
  const modelCards: Record<string, ResolvedModelV2> = Object.fromEntries(
    sortedEntries(models).map(([id, model]) => [
      id,
      { id, ...model, providers: [...(modelProviders.get(id) ?? [])] },
    ]),
  );
  return { api, models: modelsCatalog, index, providerShards, modelCards };
}

export function exportV2JsonSchema() {
  const contracts = {
    developerFile: developerSchema,
    modelFile: modelSchema,
    providerFile: providerSchema,
    providerModelFile: providerModelSchema,
    aliasesFile: aliasesSchema,
  };
  const schema = z.toJSONSchema(normalizedCatalogSchema, {
    target: 'draft-2020-12',
    reused: 'ref',
  });
  return {
    ...schema,
    // Each file contract has its own resource base for recursive local references.
    $defs: {
      ...schema.$defs,
      ...Object.fromEntries(
        Object.entries(contracts).map(([name, schema]) => [
          name,
          {
            $id: `https://models.lmspeed.net/v2/schema/${name}.json`,
            ...z.toJSONSchema(schema, { reused: 'ref' }),
          },
        ]),
      ),
    },
  };
}
