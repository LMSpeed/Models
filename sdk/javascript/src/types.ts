export interface Fields {
  [field: string]: unknown;
}

export interface Developer extends Fields {
  name: string;
  icon?: string;
  website?: string;
  description?: string;
}

export interface Modalities extends Fields {
  input?: string[];
  output?: string[];
}

export interface Capabilities extends Fields {
  tools?: Fields & { supported: boolean };
  reasoning?: Fields & {
    supported: boolean;
    effort?: string[];
    default?: Fields & { type: string; value: unknown };
  };
  cache?: Fields | false;
  service_tier?: string[];
  batch?: boolean;
  structured_output?: boolean;
}

export interface Limit extends Fields {
  context?: number;
  input?: number;
  output?: number;
  request_bytes?: number;
  image?: Fields;
  pdf?: Fields;
}

export interface Link extends Fields {
  url: string;
  label?: string;
  type?: string;
}

export interface Model extends Fields {
  name: string;
  type: string;
  family?: string;
  icon?: string;
  description?: string;
  status?: string;
  release_date?: string;
  last_updated?: string;
  open_weights?: boolean;
  license?: string;
  knowledge?: string;
  modalities?: Modalities;
  capabilities?: Capabilities;
  limit?: Limit;
  languages?: string[];
  parameters?: Fields;
  specs?: Fields;
  links?: Link[];
  sources?: Link[];
  weights?: Link[];
  benchmarks?: Fields[];
}

export interface ModelCard extends Model {
  id: string;
  providers: string[];
}

export interface Protocol extends Fields {
  base_url?: string;
  path?: string;
  sdk?: Fields & { aisdk?: string; opencodeai?: string };
  compatibility?: Fields & {
    reasoning_field?: string;
    max_tokens_field?: string;
    media_input?: string;
  };
  capabilities?: Capabilities;
}

export interface ProviderModel extends Model {
  id: string;
  model?: string;
  api?: Record<string, Protocol>;
  recommended_api?: string;
  cost?: Fields;
  experimental?: Fields;
}

export interface Provider extends Developer {
  id: string;
  doc?: string;
  api?: string;
  env?: string[];
  npm?: string;
  opencodeai?: string;
  models: Record<string, ProviderModel>;
}

export type ProviderOverride = Partial<Model> & {
  model?: string;
  shared?: number[];
  omit?: string[];
  api?: Record<string, Protocol>;
};

export interface NormalizedProvider extends Developer {
  api?: string;
  npm?: string;
  opencodeai?: string;
  shared?: ProviderOverride[];
  models: Record<string, ProviderOverride>;
}

interface Build extends Fields {
  schemaVersion: 2;
  buildHash: string;
}

export interface Models extends Build {
  counts: Fields & { developers: number; models: number };
  developers: Record<string, Developer>;
  models: Record<string, Model>;
  aliases: Record<string, string>;
}

export interface NormalizedCatalog extends Models {
  counts: Models['counts'] & { providers: number; providerModels: number };
  providers: Record<string, NormalizedProvider>;
}

export interface IndexEntry extends Developer {
  id: string;
  doc?: string;
  hash: string;
  bytes: number;
  modelCount: number;
  types: string[];
}

export interface ProviderIndex extends Build {
  providers: Record<string, IndexEntry>;
}
