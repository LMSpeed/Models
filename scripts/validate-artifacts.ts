import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  localePath,
  locales,
  markdownPath,
  sections,
  siteUrl,
} from '../apps/site/src/lib/catalogue';
import { hashText, normalizedCatalogSchema } from '../packages/core/src/index';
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
for (const [base, variants] of Object.entries(logoIndex.variants)) {
  assert.equal(variants.mono, `/v2/logos/${base}.svg`);
  for (const [variant, path] of Object.entries(variants)) {
    const metadata = logoIndex.icons[path];
    assert.equal(metadata.variant, variant);
    assert.equal(metadata.sha256, hashText(await read(path.slice(1))));
  }
}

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

const htmlRoutes = new Set(['404.html']);
const sitemap = await read('sitemap.xml');
for (const section of sections) {
  for (const locale of locales) {
    const path = localePath(locale, section);
    const artifact =
      path === '/' ? 'index.html' : `${path.slice(1)}/index.html`;
    htmlRoutes.add(artifact);
    const page = await read(artifact);
    const canonical = `${siteUrl}${path}`;
    assert(
      page.includes(`<html lang="${locale}">`),
      `Invalid language for ${path}`,
    );
    assert(
      page.includes(`rel="canonical" href="${canonical}"`),
      `Invalid canonical for ${path}`,
    );
    assert(
      page.includes(`property="og:url" content="${canonical}"`),
      `Invalid Open Graph URL for ${path}`,
    );
    assert(
      page.includes(
        `type="text/markdown" href="${siteUrl}${markdownPath(locale)}"`,
      ),
    );
    assert(sitemap.includes(`<loc>${canonical}</loc>`));
    for (const language of [...locales, 'x-default'] as const) {
      const alternate = localePath(
        language === 'x-default' ? 'en' : language,
        section,
      );
      const attributes = `hreflang="${language}" href="${siteUrl}${alternate}"`;
      assert(
        page.includes(attributes),
        `Missing ${language} alternate for ${path}`,
      );
      assert(
        sitemap.includes(attributes),
        `Missing sitemap alternate for ${path}`,
      );
    }
  }
}
assert.deepEqual(
  new Set(files.filter((file) => file.endsWith('.html'))),
  htmlRoutes,
);
assert.equal(sitemap.match(/<loc>/g)?.length, htmlRoutes.size - 1);

const search = await read('search.json');
assert(gzipSync(search).length < 100_000, 'Search index exceeds 100 KB gzip');
const searchItems: { kind: string; id: string; name: string }[] =
  JSON.parse(search);
for (const [kind, records] of [
  ['model', artifacts.modelCards],
  ['provider', artifacts.providerShards],
  ['developer', artifacts.models.developers],
] as const) {
  const entries = searchItems.filter((item) => item.kind === kind);
  const expected = Object.entries(records).map(
    ([id, { name }]) => [id, name] as const,
  );
  assert.equal(entries.length, expected.length, `Invalid ${kind} search count`);
  assert.deepEqual(
    new Map(entries.map(({ id, name }) => [id, name])),
    new Map(expected),
  );
}
assert.equal(
  searchItems.length,
  artifacts.api.counts.models +
    artifacts.api.counts.providers +
    artifacts.api.counts.developers,
);

for (const path of [
  ...locales.map((locale) => markdownPath(locale).slice(1)),
  'llms.txt',
  'llms-full.txt',
  'licenses/models-dev.txt',
  'licenses/logos.txt',
])
  await stat(join(directory, path));

const sizes = Object.fromEntries(
  await Promise.all(
    [
      'index.html',
      'search.json',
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
      htmlPages: htmlRoutes.size,
      providers: Object.keys(artifacts.providerShards).length,
      models: Object.keys(artifacts.modelCards).length,
      logos: Object.keys(artifacts.logos).length,
      sizes,
    },
    null,
    2,
  ),
);
