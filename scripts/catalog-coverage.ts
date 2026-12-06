import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  canonicalJson,
  hashText,
  isRecord,
  isSafePathSegment,
  isUpstreamIconSlug,
  parseToml,
} from '../packages/core/src/index';

const filePattern =
  /^(?:developers\/[^/]+|models\/[^/]+\/[^/]+|providers\/[^/]+\/(?:provider|models\/.+))\.toml$/;
const stateSchema = z.strictObject({
  schemaVersion: z.literal(2),
  modelsDevCommit: z.string().regex(/^[0-9a-f]{40}$/),
  lmspeedSpecHash: z.string().regex(/^[0-9a-f]{64}$/),
  logos: z
    .record(
      z.string().refine(isUpstreamIconSlug),
      z.string().regex(/^[0-9a-f]{64}$/),
    )
    .optional(),
  files: z.record(
    z
      .string()
      .refine(
        (file) =>
          file === 'aliases.toml' ||
          (filePattern.test(file) && file.split('/').every(isSafePathSegment)),
      ),
    z.strictObject({
      hash: z.string().regex(/^[0-9a-f]{64}$/),
      value: z.record(z.string(), z.unknown()),
      modelsDev: z
        .union([
          z.literal(true),
          z.array(z.string()),
          z.record(z.string(), z.unknown()),
        ])
        .optional(),
    }),
  ),
});
export type UpstreamState = z.infer<typeof stateSchema>;

export function readUpstreamState(root: string): UpstreamState {
  return stateSchema.parse(
    JSON.parse(readFileSync(join(root, '.sync/upstream-state.json'), 'utf8')),
  );
}

export function serializeUpstreamState({
  files,
  ...header
}: UpstreamState): string {
  const entries = Object.keys(files)
    .sort()
    .map(
      (path) => `    ${JSON.stringify(path)}: ${canonicalJson(files[path])}`,
    );
  const metadata = JSON.stringify(header, null, 2).slice(0, -2);
  return `${metadata},\n  "files": {\n${entries.join(',\n')}\n  }\n}\n`;
}

function fieldPaths(value: unknown, path: string[] = []): string[][] {
  const entries =
    isRecord(value) || Array.isArray(value) ? Object.entries(value) : [];
  return entries.length
    ? entries.flatMap(([key, child]) => fieldPaths(child, [...path, key]))
    : [path];
}

function readField(value: unknown, keys: string[]): unknown {
  for (const key of keys) {
    if (
      !(isRecord(value) || Array.isArray(value)) ||
      !Object.hasOwn(value, key)
    )
      return undefined;
    value = isRecord(value) ? value[key] : value[Number(key)];
  }
  return value;
}

export function measureModelsDevCoverage(
  root: string,
  state: UpstreamState,
  read = (file: string) => {
    const path = join(root, file);
    return existsSync(path) ? parseToml(readFileSync(path, 'utf8')) : undefined;
  },
) {
  const counters = {
    developers: { upstream: 0, covered: 0 },
    models: { upstream: 0, covered: 0 },
    providers: { upstream: 0, covered: 0 },
    providerModels: { upstream: 0, covered: 0 },
    fields: { upstream: 0, covered: 0 },
  };
  const reviewedOverrides: {
    file: string;
    field: string;
    upstream: unknown;
    published: unknown;
  }[] = [];
  const missingFiles: string[] = [];
  const missingFields: string[] = [];
  for (const [file, { hash, value, modelsDev }] of Object.entries(
    state.files,
  )) {
    if (hashText(canonicalJson(value)) !== hash)
      throw new Error(`Invalid upstream state hash for ${file}`);
    if (!modelsDev) continue;
    const group = file.startsWith('developers/')
      ? 'developers'
      : file.startsWith('models/')
        ? 'models'
        : file.endsWith('/provider.toml')
          ? 'providers'
          : 'providerModels';
    counters[group].upstream++;
    const current = read(file);
    if (current) counters[group].covered++;
    else missingFiles.push(file);
    const upstream = isRecord(modelsDev)
      ? modelsDev
      : modelsDev === true
        ? value
        : Object.fromEntries(
            modelsDev.map((key) => {
              if (!Object.hasOwn(value, key))
                throw new Error(`Unknown baseline field ${key} in ${file}`);
              return [key, value[key]];
            }),
          );
    for (const field of fieldPaths(upstream)) {
      counters.fields.upstream++;
      const published = readField(current, field);
      if (published !== undefined) {
        counters.fields.covered++;
        if (isRecord(modelsDev)) {
          const original = readField(upstream, field);
          if (
            canonicalJson(original) !== canonicalJson(published) &&
            canonicalJson(published) === canonicalJson(readField(value, field))
          ) {
            reviewedOverrides.push({
              file,
              field: `/${field.join('/')}`,
              upstream: original,
              published,
            });
          }
        }
      } else missingFields.push(`${file}#${field.join('/')}`);
    }
  }
  reviewedOverrides.sort(
    (a, b) =>
      a.file.localeCompare(b.file, 'en') ||
      a.field.localeCompare(b.field, 'en'),
  );
  return {
    counts: counters,
    missingFiles,
    missingFields,
    reviewedOverrides,
    fieldCoverageScope:
      'Counts normalized models.dev field paths present in the catalog, excluding zero limit sentinels and v1 compatibility fields. Reviewed LMSpeed corrections to baseline values appear in reviewedOverrides.',
  };
}
