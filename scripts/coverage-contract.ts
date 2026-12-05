import { z } from 'zod';
import {
  type NormalizedCatalogV2,
  SCHEMA_VERSION,
} from '../packages/core/src/index';

const count = z.object({
  upstream: z.int().positive(),
  covered: z.int().nonnegative(),
});
const reportSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  baselineCommit: z.string().regex(/^[0-9a-f]{40}$/),
  counts: z.object({
    developers: count,
    models: count,
    providers: count,
    providerModels: count,
    fields: count,
  }),
  developerCoverage: z.number(),
  modelCoverage: z.number(),
  providerCoverage: z.number(),
  providerModelCoverage: z.number(),
  fieldCoverage: z.number(),
  missingFiles: z.array(z.string()),
  missingFields: z.array(z.string()),
  extraModels: z.array(z.string()),
  supersetAchieved: z.boolean(),
});

export function validateCoverage(
  input: unknown,
  catalog: Pick<NormalizedCatalogV2, 'counts' | 'models'>,
  baselineCommit?: string,
) {
  const report = reportSchema.parse(input);
  if (baselineCommit && report.baselineCommit !== baselineCommit)
    throw new Error('Coverage report identifies a different upstream baseline');
  const { fields, ...inventory } = report.counts;
  const ratios = {
    developers: report.developerCoverage,
    models: report.modelCoverage,
    providers: report.providerCoverage,
    providerModels: report.providerModelCoverage,
    fields: report.fieldCoverage,
  };
  let missingFiles = 0;
  for (const [key, { upstream, covered }] of Object.entries(inventory)) {
    const group = key as keyof typeof inventory;
    if (covered > catalog.counts[group])
      throw new Error(`Coverage exceeds the catalog count for ${key}`);
    missingFiles += upstream - covered;
  }
  for (const [key, { upstream, covered }] of Object.entries(report.counts)) {
    if (
      covered > upstream ||
      covered / upstream !== ratios[key as keyof typeof ratios]
    )
      throw new Error(`Invalid coverage denominator for ${key}`);
  }
  if (
    report.missingFiles.length !== missingFiles ||
    report.missingFields.length !== fields.upstream - fields.covered ||
    new Set(report.extraModels).size !== report.extraModels.length ||
    report.extraModels.some((id) => !Object.hasOwn(catalog.models, id)) ||
    report.extraModels.length !==
      catalog.counts.models - inventory.models.covered
  )
    throw new Error('Invalid coverage inventory');
  if (
    report.supersetAchieved !==
    (missingFiles === 0 &&
      fields.covered === fields.upstream &&
      report.extraModels.length > 0)
  )
    throw new Error('Unproven superset claim');
  return report;
}
