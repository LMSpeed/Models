import { z } from 'zod';
import {
  canonicalJson,
  hashText,
  modelsCatalogSchema,
  normalizedCatalogSchema,
  SCHEMA_VERSION,
} from '../packages/core/src/index';
import { validateCoverage } from './coverage-contract';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const count = z.int().nonnegative();
const deploymentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  commit,
  buildHash: hash,
  builtAt: z.iso.datetime(),
  counts: normalizedCatalogSchema.shape.counts,
});
const indexSchema = modelsCatalogSchema
  .pick({ schemaVersion: true, buildHash: true })
  .extend({
    providers: z.record(
      z.string(),
      z.object({
        id: z.string(),
        name: z.string(),
        icon: z.string(),
        hash,
        bytes: z.int().positive(),
        modelCount: count,
        types: z.array(z.string()),
      }),
    ),
  });

async function json(base: string, path: string): Promise<unknown> {
  const response = await fetch(new URL(path, base), {
    cache: 'no-cache',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

async function inspectPublishedCatalog(base = 'https://models.lmspeed.net') {
  const [api, models, index, deployment, coverage] = await Promise.all([
    json(base, '/v2/api.json').then(normalizedCatalogSchema.parse),
    json(base, '/v2/models.json').then(modelsCatalogSchema.parse),
    json(base, '/v2/index.json').then(indexSchema.parse),
    json(base, '/deployment.json').then(deploymentSchema.parse),
    json(base, '/coverage/models-dev.json'),
  ]);
  const { providers, buildHash, counts: _counts, ...core } = api;
  if (hashText(canonicalJson({ ...core, providers })) !== buildHash)
    throw new Error('Published API does not match its build hash');
  if (
    deployment.buildHash !== buildHash ||
    index.buildHash !== buildHash ||
    models.buildHash !== buildHash
  )
    throw new Error('Published artifacts have inconsistent build hashes');
  if (
    canonicalJson(deployment.counts) !== canonicalJson(api.counts) ||
    api.counts.models !== Object.keys(api.models).length ||
    api.counts.developers !== Object.keys(api.developers).length ||
    api.counts.providerModels !==
      Object.values(providers).reduce(
        (sum, provider) => sum + Object.keys(provider.models).length,
        0,
      ) ||
    models.counts.models !== api.counts.models ||
    models.counts.developers !== api.counts.developers ||
    canonicalJson([models.developers, models.models, models.aliases]) !==
      canonicalJson([api.developers, api.models, api.aliases]) ||
    Object.keys(index.providers).length !== api.counts.providers ||
    Object.entries(index.providers).some(
      ([id, entry]) =>
        entry.id !== id ||
        !Object.hasOwn(providers, id) ||
        entry.modelCount !== Object.keys(providers[id].models).length,
    )
  )
    throw new Error('Published artifacts have inconsistent catalog content');

  const report = validateCoverage(coverage, api);
  if (!report.supersetAchieved)
    throw new Error('Live catalog is missing upstream coverage');
  return { commit: deployment.commit, buildHash, ...api.counts };
}

console.log(
  JSON.stringify(await inspectPublishedCatalog(process.env.MODELS_URL)),
);
