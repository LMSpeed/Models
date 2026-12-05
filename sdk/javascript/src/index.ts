import type {
  Fields,
  Model,
  ModelCard,
  Models,
  NormalizedCatalog,
  Provider,
  ProviderIndex,
  ProviderModel,
} from './types';

export type * from './types';
export const SDK_VERSION = '0.2.0';
export const SCHEMA_VERSION = 2;
export const DEFAULT_URL = 'https://models.lmspeed.net';

export type Resolution =
  | { status: 'resolved'; canonicalId: string }
  | { status: 'not_found' | 'ambiguous'; candidates: readonly string[] };

export interface Filter {
  type?: string;
  status?: string;
  input?: string;
  output?: string;
  developerId?: string;
}

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): Fields {
  if (!isRecord(value)) throw new TypeError('Expected a JSON object');
  return value;
}

function own<T>(
  values: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

function envelope(value: unknown): Fields {
  const data = record(value);
  if (data.schemaVersion !== SCHEMA_VERSION) {
    throw new TypeError('Expected schemaVersion 2');
  }
  return data;
}

function modelsDocument(value: unknown): Models {
  const data = envelope(value);
  for (const key of ['models', 'developers', 'aliases', 'counts'])
    record(data[key]);
  return data as Models;
}

function shard(value: unknown, id: string): Fields {
  const data = record(value);
  // The compiler emits bare shards. Check the version if a publisher supplies it.
  if (data.schemaVersion !== undefined) envelope(data);
  if (data.id !== id) throw new TypeError(`Expected shard ${id}`);
  return data;
}

function merge(base: Fields, override: Fields): Fields {
  const entries = new Map(Object.entries(base));
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const previous = entries.get(key);
    entries.set(
      key,
      isRecord(previous) &&
        isRecord(value) &&
        (value.supported === undefined ||
          value.supported === previous.supported) &&
        (value.type === undefined || value.type === previous.type)
        ? merge(previous, value)
        : value,
    );
  }
  return Object.fromEntries(entries);
}

function omitAtPath(base: Fields, [key, ...rest]: string[]): Fields {
  if (!key || !Object.hasOwn(base, key)) return base;
  const { [key]: value, ...other } = base;
  if (!rest.length) return other;
  if (!isRecord(value)) return base;
  const child = omitAtPath(value, rest);
  return Object.keys(child).length ? { ...other, [key]: child } : other;
}

export function resolveProviderModel(
  catalog: Pick<NormalizedCatalog, 'models' | 'providers'>,
  providerId: string,
  providerModelId: string,
): ProviderModel | undefined {
  const provider = own(catalog.providers, providerId);
  const entry = provider && own(provider.models, providerModelId);
  if (!provider || !entry) return undefined;
  const base = entry.model ? own(catalog.models, entry.model) : undefined;
  const fields: Fields = base ?? {};
  const { schema: _schema, ...canonical } = fields;
  const {
    schema: _entrySchema,
    provider_model_id: _externalId,
    omit,
    shared,
    ...local
  } = entry;
  const overrides: Fields = Object.create(null);
  for (const ref of shared ?? []) {
    const value =
      Array.isArray(provider.shared) && Number.isSafeInteger(ref) && ref >= 0
        ? provider.shared[ref]
        : undefined;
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
  const result = {
    ...merge(inherited, overrides),
    id: providerModelId,
    name: overrides.name ?? base?.name ?? providerModelId,
    type: overrides.type ?? base?.type ?? 'chat',
  } as ProviderModel;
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
    const first = Object.keys(result.api)[0];
    if (first !== undefined) result.recommended_api ??= first;
  }
  return result;
}

export class Catalog {
  readonly models: Models['models'];
  readonly providers: Record<string, Provider>;
  private readonly names = new Map<string, Resolution>();

  private constructor(
    public readonly data: NormalizedCatalog,
    public readonly baseUrl: string,
  ) {
    this.models = data.models;
    const names = new Map<string, Set<string>>();
    const add = (key: string, id: string) => {
      const slash = key.indexOf('/');
      if (slash < 0) return;
      const name = key.slice(slash + 1);
      const ids = names.get(name) ?? new Set<string>();
      ids.add(id);
      names.set(name, ids);
    };
    for (const id of Object.keys(data.models)) add(id, id);
    for (const [key, id] of Object.entries(data.aliases)) add(key, id);
    for (const [name, ids] of names) {
      const candidates = Object.freeze([...ids].sort());
      this.names.set(
        name,
        candidates.length === 1
          ? { status: 'resolved', canonicalId: candidates[0] }
          : { status: 'ambiguous', candidates },
      );
    }
    this.providers = Object.fromEntries(
      Object.entries(data.providers).map(([id, provider]) => {
        const { models, shared: _shared, ...fields } = provider;
        return [
          id,
          {
            ...fields,
            id,
            models: Object.fromEntries(
              Object.keys(record(models)).map((key) => [
                key,
                resolveProviderModel(data, id, key) as ProviderModel,
              ]),
            ),
          },
        ];
      }),
    );
  }

  static fromJson(input: unknown, baseUrl = DEFAULT_URL): Catalog {
    const value: unknown =
      typeof input === 'string' ? JSON.parse(input) : input;
    const data = modelsDocument(value);
    record(data.providers);
    return new Catalog(data as NormalizedCatalog, baseUrl.replace(/\/+$/, ''));
  }

  resolveModelId(idOrAlias: string, namespace?: string): Resolution {
    if (Object.hasOwn(this.models, idOrAlias))
      return { status: 'resolved', canonicalId: idOrAlias };
    const key = namespace ? `${namespace}/${idOrAlias}` : idOrAlias;
    const id = Object.hasOwn(this.models, key)
      ? key
      : own(this.data.aliases, key);
    if (id !== undefined) return { status: 'resolved', canonicalId: id };
    return (
      (!namespace && this.names.get(key)) || {
        status: 'not_found',
        candidates: [],
      }
    );
  }

  getModel(idOrAlias: string, namespace?: string): Model | undefined {
    const result = this.resolveModelId(idOrAlias, namespace);
    return result.status === 'resolved'
      ? own(this.models, result.canonicalId)
      : undefined;
  }

  getProvider(id: string): Provider | undefined {
    return own(this.providers, id);
  }

  getProviderModel(
    providerId: string,
    modelId: string,
  ): ProviderModel | undefined {
    const provider = this.getProvider(providerId);
    return provider && own(provider.models, modelId);
  }

  filterModels(filter: Filter = {}): Model[] {
    return Object.entries(this.models)
      .filter(
        ([id, model]) =>
          (!filter.type || model.type === filter.type) &&
          (!filter.status || model.status === filter.status) &&
          (!filter.input || model.modalities?.input?.includes(filter.input)) &&
          (!filter.output ||
            model.modalities?.output?.includes(filter.output)) &&
          (!filter.developerId || id.startsWith(`${filter.developerId}/`)),
      )
      .map(([, model]) => model);
  }

  iconUrl(icon: string): string {
    return `${this.baseUrl}/v2/logos/${segment(icon)}.svg`;
  }
}

function segment(value: string): string {
  if (!value || value === '.' || value === '..' || value.includes('/')) {
    throw new TypeError('Expected a single URL path segment');
  }
  return encodeURIComponent(value);
}

export interface ClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

type Flight<T> = {
  controller: AbortController;
  promise: Promise<T>;
  callers: number;
};

class Endpoint<T> {
  private cache?: { value: T; etag: string | null };
  private flight?: Flight<T>;

  get current(): T | undefined {
    return this.cache?.value;
  }

  async load(
    request: (etag: string | null, signal: AbortSignal) => Promise<Response>,
    decode: (body: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    if (!this.flight) {
      const controller = new AbortController();
      const flight: Flight<T> = {
        controller,
        callers: 0,
        promise: Promise.resolve()
          .then(async () => {
            const response = await request(
              this.cache?.etag ?? null,
              controller.signal,
            );
            if (response.status === 304 && this.cache) return this.cache.value;
            if (!response.ok)
              throw new Error(`Catalog HTTP ${response.status}`);
            const value = decode(await response.json());
            controller.signal.throwIfAborted();
            this.cache = { value, etag: response.headers.get('etag') };
            return value;
          })
          .finally(() => {
            if (this.flight === flight) this.flight = undefined;
          }),
      };
      this.flight = flight;
    }
    const flight = this.flight;
    flight.callers++;
    let abort: (() => void) | undefined;
    try {
      if (!signal) return await flight.promise;
      return await Promise.race([
        flight.promise,
        new Promise<never>((_, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } finally {
      if (abort) signal?.removeEventListener('abort', abort);
      if (--flight.callers === 0 && this.flight === flight) {
        this.flight = undefined;
        flight.controller.abort();
      }
    }
  }
}

export class Client {
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly full = new Endpoint<Catalog>();
  private readonly index = new Endpoint<ProviderIndex>();
  private readonly models = new Endpoint<Models>();
  private readonly providers = new Map<string, Endpoint<Provider>>();
  private readonly cards = new Map<string, Endpoint<ModelCard>>();

  constructor(options: ClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  get current(): Catalog | undefined {
    return this.full.current;
  }

  private load<T>(
    endpoint: Endpoint<T>,
    path: string,
    decode: (body: unknown) => T,
    signal?: AbortSignal,
  ) {
    return endpoint.load(
      (etag, flightSignal) =>
        this.fetcher(`${this.baseUrl}/v2/${path}.json`, {
          headers: etag ? { 'If-None-Match': etag } : undefined,
          signal: AbortSignal.any([
            flightSignal,
            AbortSignal.timeout(this.timeoutMs),
          ]),
        }),
      decode,
      signal,
    );
  }

  private resource<T>(
    endpoints: Map<string, Endpoint<T>>,
    id: string,
  ): Endpoint<T> {
    let endpoint = endpoints.get(id);
    if (!endpoint) {
      endpoint = new Endpoint();
      endpoints.set(id, endpoint);
    }
    return endpoint;
  }

  refresh(signal?: AbortSignal): Promise<Catalog> {
    return this.load(
      this.full,
      'api',
      (body) => Catalog.fromJson(body, this.baseUrl),
      signal,
    );
  }

  fetchModels(signal?: AbortSignal): Promise<Models> {
    return this.load(this.models, 'models', modelsDocument, signal);
  }

  fetchIndex(signal?: AbortSignal): Promise<ProviderIndex> {
    return this.load(
      this.index,
      'index',
      (body) => {
        const data = envelope(body);
        record(data.providers);
        return data as ProviderIndex;
      },
      signal,
    );
  }

  async fetchProvider(id: string, signal?: AbortSignal): Promise<Provider> {
    const key = segment(id);
    return this.load(
      this.resource(this.providers, id),
      `providers/${key}`,
      (body) => {
        const data = shard(body, id);
        record(data.models);
        return data as Provider;
      },
      signal,
    );
  }

  async fetchModel(id: string, signal?: AbortSignal): Promise<ModelCard> {
    const parts = id.split('/');
    if (parts.length !== 2)
      throw new TypeError('Expected developer/model canonical ID');
    return this.load(
      this.resource(this.cards, id),
      `models/${parts.map(segment).join('/')}`,
      (body) => {
        const data = shard(body, id);
        if (!Array.isArray(data.providers))
          throw new TypeError('Expected model provider list');
        return data as ModelCard;
      },
      signal,
    );
  }
}
