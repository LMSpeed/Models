import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  canonicalJson,
  createIconSchema,
  createLogoMappingSchema,
  hashText,
  loadAvailableIconSlugs,
  loadCatalogFromDisk,
  parseToml,
  SCHEMA_VERSION,
  writeToml,
} from '../packages/core/src/index';
import {
  measureModelsDevCoverage,
  serializeUpstreamState,
} from './catalog-coverage';
import {
  importUpstreamCatalog,
  repository,
  specsUrl,
} from './upstream-catalog';

const root = resolve(import.meta.dirname, '..');
const { drafts, logos, state, ambiguousAliases, normalization, license } =
  await importUpstreamCatalog();
const { files, modelsDevCommit } = state;
const iconSchema = createIconSchema(
  new Set([...loadAvailableIconSlugs(root), ...logos.keys()]),
);
const logoMappingSchema = createLogoMappingSchema(iconSchema);
const existingMapping = logoMappingSchema.parse(
  JSON.parse(readFileSync(join(root, 'logos/mapping.json'), 'utf8')),
);
const mapping = logoMappingSchema.parse({
  models: existingMapping.models ?? {},
  families: existingMapping.families,
  developers: Object.fromEntries(
    [...drafts].flatMap(([file, { value }]) =>
      file.startsWith('developers/') && value.icon
        ? [[file.slice(11, -5), value.icon]]
        : [],
    ),
  ),
});
for (const [file, { value, comments }] of drafts)
  writeToml(join(root, file), value, comments);
writeFileSync(
  join(root, 'logos/mapping.json'),
  `${JSON.stringify(JSON.parse(canonicalJson(mapping)), null, 2)}\n`,
);
const upstreamLogoDir = join(root, 'logos/upstream');
mkdirSync(upstreamLogoDir, { recursive: true });
for (const [slug, svg] of logos)
  writeFileSync(join(upstreamLogoDir, `${slug}.svg`), svg);
const catalog = loadCatalogFromDisk(root);
for (const [file, { hash }] of Object.entries(files)) {
  if (
    hashText(
      canonicalJson(parseToml(readFileSync(join(root, file), 'utf8'))),
    ) !== hash
  ) {
    throw new Error(`TOML round-trip changed ${file}`);
  }
}
const coverage = measureModelsDevCoverage(root, state);
if (coverage.missingFiles.length || coverage.missingFields.length)
  throw new Error('Incomplete models.dev import');
mkdirSync(join(root, '.sync'), { recursive: true });
writeFileSync(
  join(root, '.sync/upstream-state.json'),
  serializeUpstreamState(state),
);
const extraModels = Object.keys(catalog.models)
  .filter((id) => !files[`models/${id}.toml`]?.modelsDev)
  .sort();
const report = {
  schemaVersion: SCHEMA_VERSION,
  baselineCommit: modelsDevCommit,
  ...coverage,
  developerCoverage: 1,
  modelCoverage: 1,
  providerCoverage: 1,
  providerModelCoverage: 1,
  fieldCoverage: 1,
  supersetAchieved: extraModels.length > 0,
  fieldCoverageScope:
    'Normalized v2 fields, with zero limit sentinels and v1 compatibility fields excluded.',
  extraModels,
  upstreamLogoAssets: logos.size,
  ambiguousAliases,
  normalization,
};
writeFileSync(
  join(root, 'coverage/models-dev.json'),
  `${JSON.stringify(report, null, 2)}\n`,
);

const logoNotice = readFileSync(join(root, 'logos/NOTICE.md'), 'utf8');
const lobeLicense = logoNotice
  .split('\n## models.dev')[0]
  .slice(logoNotice.indexOf('MIT License'));
writeFileSync(
  join(root, 'NOTICE.md'),
  `${[
    '# Third-party attribution',
    '## models.dev',
    `Developer, model and provider metadata and sanitized logo SVGs include content from [anomalyco/models.dev](${repository}).`,
    license,
    '## LMSpeed model specifications',
    `LMSpeed-owned source metadata is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The model specifications from [LMSpeed](${specsUrl}) were adapted into the v2 catalog. The snapshot identifier is recorded in \`.sync/upstream-state.json\`.`,
    '## LobeHub Icons',
    'LobeHub icon slugs refer to the MIT-licensed [@lobehub/icons-static-svg](https://github.com/lobehub/lobe-icons) package. SVG assets are extracted from the pinned dependency at build time.',
    lobeLicense.trim(),
  ].join('\n\n')}\n`,
);
console.log(JSON.stringify(report.counts));
