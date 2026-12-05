import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { z } from 'zod';
import {
  canonicalJson,
  compileCatalogV2,
  exportV2JsonSchema,
  isUpstreamIconSlug,
  loadCatalogFromDisk,
  loadLobeHubIconSlugs,
  normalizedCatalogSchema,
  resolveProviderModel,
  SCHEMA_VERSION,
} from '../packages/core/src/index';
import { sanitizeSvg } from '../packages/publish/src/logos';
import {
  measureModelsDevCoverage,
  readUpstreamState,
} from './catalog-coverage';

const root = process.cwd();
const catalog = loadCatalogFromDisk(root);
const state = readUpstreamState(root);
const { counts, missingFiles, missingFields } = measureModelsDevCoverage(
  root,
  state,
);

const coverageCount = z.strictObject({
  upstream: z.int().positive(),
  covered: z.int().positive(),
});
const complete = z.literal(1);
const report = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    baselineCommit: z.literal(state.modelsDevCommit),
    counts: z.record(
      z.enum(['developers', 'models', 'providers', 'providerModels', 'fields']),
      coverageCount,
    ),
    developerCoverage: complete,
    modelCoverage: complete,
    providerCoverage: complete,
    providerModelCoverage: complete,
    fieldCoverage: complete,
    missingFiles: z.array(z.never()).max(0),
    missingFields: z.array(z.never()).max(0),
    supersetAchieved: z.literal(true),
    upstreamLogoAssets: z.literal(Object.keys(state.logos ?? {}).length),
  })
  .parse(
    JSON.parse(readFileSync(join(root, 'coverage/models-dev.json'), 'utf8')),
  );

if (missingFiles.length || missingFields.length) {
  throw new Error(
    `models.dev coverage gap in ${missingFiles.length} files and ${missingFields.length} fields: ${[
      ...missingFiles.slice(0, 10),
      ...missingFields.slice(0, 10),
    ].join(', ')}`,
  );
}
for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
  const { upstream, covered } = counts[key];
  if (
    !upstream ||
    covered !== upstream ||
    report.counts[key].upstream !== upstream ||
    report.counts[key].covered !== covered
  ) {
    throw new Error(`Inconsistent models.dev ${key} coverage`);
  }
}
if (Object.keys(catalog.models).length <= counts.models.upstream) {
  throw new Error('A strict superset must include extra canonical models');
}

const compiled = compileCatalogV2(catalog);
normalizedCatalogSchema.parse(compiled.api);
// Resolve the same listings directly from TOML and through the compiled wire
// format to verify that normalization and shared overrides preserve all values.
const source = { providers: catalog.providers, models: compiled.api.models };
for (const [providerId, provider] of Object.entries(compiled.providerShards)) {
  for (const [modelId, resolved] of Object.entries(provider.models)) {
    if (
      canonicalJson(resolved) !==
      canonicalJson(resolveProviderModel(source, providerId, modelId))
    ) {
      throw new Error(
        `Normalization lost provider model fields for ${providerId}/${modelId}`,
      );
    }
  }
}
exportV2JsonSchema();
const api = JSON.stringify(compiled.api);
const models = JSON.stringify(compiled.models);
const index = JSON.stringify(compiled.index);
const apiBytes = Buffer.byteLength(api);
if (apiBytes >= 5_000_000) {
  throw new Error(
    `The normalized API is ${apiBytes} bytes and must be below 5 MB`,
  );
}
const icons = new Set(
  [compiled.api.developers, compiled.api.models, compiled.api.providers]
    .flatMap((records) => Object.values(records).map(({ icon }) => icon))
    .filter((icon) => icon !== undefined),
);
const logoDir = join(root, 'logos');
const upstreamDir = join(logoDir, 'upstream');
const lobeHub = loadLobeHubIconSlugs();
const upstream = new Set<string>();
if (!lstatSync(logoDir).isDirectory())
  throw new Error('Expected a regular logos directory');
for (const entry of readdirSync(logoDir, {
  recursive: true,
  withFileTypes: true,
})) {
  const path = join(entry.parentPath, entry.name);
  if (entry.isSymbolicLink())
    throw new Error(`Unexpected logo symlink: ${path}`);
  if (!entry.name.toLowerCase().endsWith('.svg')) continue;
  const slug = entry.name.slice(0, -4);
  if (
    entry.parentPath !== upstreamDir ||
    !entry.isFile() ||
    !entry.name.endsWith('.svg') ||
    !isUpstreamIconSlug(slug)
  ) {
    throw new Error(`Expected a safe upstream SVG at ${path}`);
  }
  if (lobeHub.has(slug))
    throw new Error(`Upstream SVG shadows a LobeHub icon: ${slug}`);
  if (!icons.has(slug)) throw new Error(`Unused upstream SVG: ${slug}`);
  sanitizeSvg(readFileSync(path, 'utf8'));
  upstream.add(slug);
}

console.log(
  JSON.stringify(
    {
      baselineCommit: state.modelsDevCommit,
      buildHash: compiled.api.buildHash,
      ...compiled.api.counts,
      apiBytes,
      apiGzipBytes: gzipSync(api).length,
      modelsBytes: Buffer.byteLength(models),
      modelsGzipBytes: gzipSync(models).length,
      indexBytes: Buffer.byteLength(index),
      uniqueLobeHubIcons: [...icons].filter((icon) => lobeHub.has(icon)).length,
      uniqueUpstreamIcons: upstream.size,
      modelsDevCoverage: counts,
    },
    null,
    2,
  ),
);
