import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  aliasesSchema,
  createIconSchema,
  createLogoMappingSchema,
  type DeveloperFile,
  developerSchema,
  type LogoMapping,
  type ModelFile,
  modelSchema,
  type ProviderFile,
  type ProviderModelFile,
  providerModelSchema,
  providerSchema,
} from './schema';
import { readToml } from './toml';
import { isSafePathSegment, loadAvailableIconSlugs } from './validation';

export interface RepoCatalog {
  developers: Record<string, DeveloperFile>;
  models: Record<string, ModelFile>;
  providers: Record<
    string,
    ProviderFile & { models: Record<string, ProviderModelFile> }
  >;
  aliases: Record<string, string>;
  logoMapping?: LogoMapping;
}

function assertSafe(segment: string, path: string): void {
  if (!isSafePathSegment(segment))
    throw new Error(`Windows-unsafe path segment in ${path}`);
}

function directories(path: string): string[] {
  return readdirSync(path, { withFileTypes: true })
    .map((entry) => {
      const child = join(path, entry.name);
      assertSafe(entry.name, child);
      if (!entry.isDirectory())
        throw new Error(`Expected a regular directory: ${child}`);
      return entry.name;
    })
    .sort();
}

export function listCatalogTomlFiles(path: string, nested = false): string[] {
  return readdirSync(path, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)))
    .flatMap((entry) => {
      const child = join(path, entry.name);
      assertSafe(entry.name, child);
      if (nested && entry.isDirectory()) {
        return listCatalogTomlFiles(child, true).map(
          (file) => `${entry.name}/${file}`,
        );
      }
      if (!entry.isFile() || !entry.name.endsWith('.toml')) {
        throw new Error(`Expected a regular TOML file: ${child}`);
      }
      assertSafe(entry.name.slice(0, -5), child);
      return [entry.name];
    });
}

export function loadCatalogFromDisk(root: string): RepoCatalog {
  for (const name of ['developers', 'models', 'providers', 'logos']) {
    if (!lstatSync(join(root, name)).isDirectory())
      throw new Error(`Expected a regular directory: ${name}`);
  }
  for (const name of ['aliases.toml', 'logos/mapping.json']) {
    if (!lstatSync(join(root, name)).isFile())
      throw new Error(`Expected a regular file: ${name}`);
  }
  const icon = createIconSchema(loadAvailableIconSlugs(root));
  const developerFileSchema = developerSchema.extend({ icon: icon.optional() });
  const modelFileSchema = modelSchema.extend({ icon: icon.optional() });
  const providerFileSchema = providerSchema.extend({ icon: icon.optional() });

  const developerDir = join(root, 'developers');
  const developers = Object.fromEntries(
    listCatalogTomlFiles(developerDir).map((file) => {
      const id = file.slice(0, -5);
      if (id === 'stealth')
        throw new Error('Developer stealth is an anonymous placeholder');
      return [id, readToml(join(developerDir, file), developerFileSchema)];
    }),
  );

  const modelsDir = join(root, 'models');
  const models = Object.fromEntries(
    directories(modelsDir).flatMap((id) => {
      if (!Object.hasOwn(developers, id))
        throw new Error(`Unknown developer: ${id}`);
      const directory = join(modelsDir, id);
      return listCatalogTomlFiles(directory).map((file) => [
        `${id}/${file.slice(0, -5)}`,
        readToml(join(directory, file), modelFileSchema),
      ]);
    }),
  );

  const providersDir = join(root, 'providers');
  const providers = Object.fromEntries(
    directories(providersDir).map((providerId) => {
      const directory = join(providersDir, providerId);
      const modelsDir = join(directory, 'models');
      let hasModelsDirectory = false;
      let hasMetadata = false;
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === 'provider.toml' && entry.isFile())
          hasMetadata = true;
        else if (entry.name === 'models' && entry.isDirectory())
          hasModelsDirectory = true;
        else
          throw new Error(`Unexpected entry: ${join(directory, entry.name)}`);
      }
      if (!hasMetadata) throw new Error(`Missing provider.toml: ${providerId}`);
      const provider = readToml(
        join(directory, 'provider.toml'),
        providerFileSchema,
      );
      const providerModels = new Map<string, ProviderModelFile>();
      for (const file of hasModelsDirectory
        ? listCatalogTomlFiles(modelsDir, true)
        : []) {
        const value = readToml(join(modelsDir, file), providerModelSchema);
        const id = value.provider_model_id ?? file.slice(0, -5);
        if (providerModels.has(id))
          throw new Error(`Duplicate provider model ID: ${providerId}/${id}`);
        if (value.model && !Object.hasOwn(models, value.model)) {
          throw new Error(
            `${providerId}/${id} references unknown canonical model: ${value.model}`,
          );
        }
        providerModels.set(id, value);
      }
      return [
        providerId,
        { ...provider, models: Object.fromEntries(providerModels) },
      ];
    }),
  );

  const aliases = readToml(join(root, 'aliases.toml'), aliasesSchema);
  for (const [alias, target] of Object.entries(aliases)) {
    if (!Object.hasOwn(models, target))
      throw new Error(`Alias ${alias} references unknown model: ${target}`);
    if (Object.hasOwn(models, alias) && alias !== target) {
      throw new Error(`Alias ${alias} conflicts with a canonical ID`);
    }
  }

  const logoMapping = createLogoMappingSchema(icon).parse(
    JSON.parse(readFileSync(join(root, 'logos/mapping.json'), 'utf8')),
  );
  for (const [id, records] of [
    [Object.keys(logoMapping.models ?? {}), models],
    [Object.keys(logoMapping.developers ?? {}), developers],
  ] as const) {
    for (const key of id) {
      if (!Object.hasOwn(records, key))
        throw new Error(`Logo mapping references unknown ID: ${key}`);
    }
  }
  return { developers, models, providers, aliases, logoMapping };
}
