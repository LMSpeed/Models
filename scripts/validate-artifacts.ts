import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { normalizedCatalogSchema } from '../packages/core/src/index';
import {
  artifacts,
  deploymentMetadata,
  logoIndex,
} from '../packages/publish/src/index';
import { assertDeployment } from './deployment';

const directory = 'apps/site/dist';
const read = (path: string) => readFile(join(directory, path), 'utf8');
const files = (
  await readdir(directory, { recursive: true, withFileTypes: true })
)
  .filter((entry) => !entry.isDirectory())
  .map((entry) =>
    relative(directory, join(entry.parentPath, entry.name)).replaceAll(
      '\\',
      '/',
    ),
  );
assert(
  files.length < 2_500,
  `Static asset count must be below 2,500 (found ${files.length})`,
);
assert(
  !files.some((file) => /(?:^|\/)v1(?:\/|$)/.test(file)),
  'Unexpected legacy API files',
);
assert(
  !files.some((file) =>
    /(?:^|\/)(?:(?:server|functions)\/|_worker\.)/.test(file),
  ),
  'Unexpected server runtime artifact',
);
for (const file of files) {
  const { size } = await stat(join(directory, file));
  assert(size <= 25 * 1024 * 1024, `Static asset exceeds 25 MiB: ${file}`);
}

const api = await read('v2/api.json');
const apiBytes = Buffer.byteLength(api);
const apiGzipBytes = gzipSync(api).length;
assert(
  apiBytes < 5_000_000 && apiGzipBytes < 650_000,
  `Normalized API exceeds budget: ${apiBytes} raw / ${apiGzipBytes} gzip bytes`,
);
normalizedCatalogSchema.parse(JSON.parse(api));
for (const [name, expected] of [
  ['api', artifacts.api],
  ['models', artifacts.models],
  ['index', artifacts.index],
] as const) {
  const versioned = name === 'api' ? api : await read(`v2/${name}.json`);
  assert.equal(versioned, JSON.stringify(expected), `Invalid v2 ${name}.json`);
  assert.equal(
    await read(`${name}.json`),
    versioned,
    `Invalid ${name}.json alias`,
  );
}

const expectedV2 = new Set([
  'api.json',
  'models.json',
  'index.json',
  'schema.json',
]);
for (const [group, extension, resources] of [
  ['providers', 'json', artifacts.providerShards],
  ['models', 'json', artifacts.modelCards],
  ['logos', 'svg', artifacts.logos],
] as const) {
  for (const [id, resource] of Object.entries(resources)) {
    const path = `${group}/${id}.${extension}`;
    expectedV2.add(path);
    assert.equal(
      await read(`v2/${path}`),
      extension === 'json' ? JSON.stringify(resource) : resource,
      `Invalid v2 ${path}`,
    );
  }
}
const v2Prefix = 'v2/';
assert.deepEqual(
  new Set(
    files
      .filter((file) => file.startsWith(v2Prefix))
      .map((file) => file.slice(v2Prefix.length)),
  ),
  expectedV2,
  'Unexpected v2 asset paths',
);
assert.equal(await read('v2/schema.json'), JSON.stringify(artifacts.schema));
assert.equal(await read('logos.json'), JSON.stringify(logoIndex));
assert.equal(await read('coverage/models-dev.json'), artifacts.coverage);
const coverage = JSON.parse(artifacts.coverage);
assert(coverage.schemaVersion === 2 && coverage.supersetAchieved === true);
assert.deepEqual(coverage.missingFiles, []);
assert.deepEqual(coverage.missingFields, []);
const expected = deploymentMetadata();
assertDeployment(
  JSON.parse(await read('deployment.json')),
  expected,
  expected.commit,
);

for (const path of [
  'index.html',
  'zh/index.html',
  'ru/index.html',
  '404.html',
  'index.md',
  'zh/index.md',
  'ru/index.md',
  'llms.txt',
  'llms-full.txt',
  'sitemap.xml',
  'licenses/models-dev.txt',
  'licenses/logos.txt',
])
  await stat(join(directory, path));

const sizes = Object.fromEntries(
  await Promise.all(
    [
      'v2/api.json',
      'v2/models.json',
      'v2/index.json',
      'v2/providers/openai.json',
      'v2/models/openai/gpt-5.json',
      'v2/logos/openai.svg',
      'v2/schema.json',
      'logos.json',
    ].map(async (path) => {
      const bytes = await readFile(join(directory, path));
      return [path, { bytes: bytes.length, gzipBytes: gzipSync(bytes).length }];
    }),
  ),
);
console.log(
  JSON.stringify(
    {
      buildHash: expected.buildHash,
      files: files.length,
      providers: Object.keys(artifacts.providerShards).length,
      models: Object.keys(artifacts.modelCards).length,
      logos: Object.keys(artifacts.logos).length,
      sizes,
    },
    null,
    2,
  ),
);
