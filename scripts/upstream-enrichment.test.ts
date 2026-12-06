import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { measureModelsDevCoverage } from './catalog-coverage';
import { importUpstreamCatalog } from './upstream-catalog';

it('user receives cited model corrections, precise input formats and a reproducible upstream comparison', async () => {
  // Given two distinct variants and a reviewed correction for the first.
  const root = mkdtempSync(join(tmpdir(), 'reviewed-models-'));
  const reference = 'https://example.org/model-card';
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  try {
    write('LICENSE', 'MIT');
    write('labs/example/lab.toml', 'schema = 2\nname = "Example"\n');
    write('providers/example/provider.toml', 'schema = 2\nname = "Example"\n');
    write(
      'packages/core/src/generate-v2.ts',
      'const DEFAULT_NPM_BASE_URLS: Record<string, string> = {\n};\n',
    );
    for (const id of ['standard', 'turbo', 'basic', 'formats']) {
      write(
        `models/example/${id}.toml`,
        'schema = 2\nname = "Upstream"\nopen_weights = false\ntype = "chat"\n[modalities]\ninput = ["text", "image/jpeg", "image/png"]\noutput = ["text"]\n[capabilities]\n',
      );
    }
    write(
      'models/example/conflict.toml',
      'schema = 2\nname = "Conflict"\ntype = "chat"\nlicense = "MIT AND Apache-2.0"\nopen_weights = true\n[modalities]\ninput = ["text"]\noutput = ["text"]\n[capabilities]\n[limit]\noutput = 65536\n[[weights]]\nurl = "https://example.org/weights"\n',
    );
    execFileSync('git', ['init', '-q', '-b', 'dev'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Tests',
        '-c',
        'user.email=tests@example.org',
        'commit',
        '-qm',
        'Upstream',
      ],
      { cwd: root },
    );
    const spec = {
      developerId: 'example',
      name: 'Upstream',
      tasks: ['text-generation'],
      modelLicense: 'MIT',
      openWeights: true,
      capabilities: {},
      specs: {},
      modalities: { input: ['text', 'image'], output: ['text'] },
      fileFormats: { input: ['application/pdf'] },
      sources: [
        {
          url: reference,
          checkedAt: '2026-10-23',
          fields: [
            '/modelLicense',
            '/openWeights',
            '/modalities/input',
            '/fileFormats/input',
            '/specs/text/maxOutputTokens',
          ],
        },
      ],
    };
    const data = {
      developers: {},
      aliases: { models: [] },
      models: {
        standard: spec,
        conflict: {
          ...spec,
          openWeights: false,
          specs: { text: { maxOutputTokens: 1048576 } },
        },
        access: {
          ...spec,
          modelLicense: 'Proprietary API; weights not released',
        },
        formats: {
          ...spec,
          specs: { image: { generation: true } },
          sources: [{ url: reference, fields: ['/modalities/input'] }],
        },
        ambiguous: {
          ...spec,
          externalIds: { 'models.dev': ['example/basic', 'example/turbo'] },
        },
        other: {
          ...spec,
          modelLicense:
            'Not a public general API; Microsoft security products only',
        },
      },
    };
    // When the importer reconciles the curated export with the pinned models.dev catalog.
    const { state } = await importUpstreamCatalog(
      root,
      `data:application/json,${encodeURIComponent(JSON.stringify({ sha256: 'a'.repeat(64), data }))}`,
    );
    const get = (id: string) => state.files[`models/example/${id}.toml`].value;
    const coverage = measureModelsDevCoverage(
      root,
      state,
      (file) => state.files[file].value,
    );
    // Then the cited fact corrects the matching model, with no attribution to missing fields or other variants.
    expect(get('standard')).toMatchObject({
      license: 'MIT',
      open_weights: true,
      modalities: {
        input: ['text', 'image/jpeg', 'image/png', 'application/pdf'],
      },
      sources: [
        {
          url: reference,
          fields: ['/license', '/modalities/input', '/open_weights'],
        },
      ],
    });
    expect(coverage).toMatchObject({
      missingFields: [],
      reviewedOverrides: expect.arrayContaining([
        {
          file: 'models/example/standard.toml',
          field: '/open_weights',
          upstream: false,
          published: true,
        },
      ]),
    });
    for (const id of ['basic', 'turbo']) {
      expect(get(id).open_weights).toBe(false);
      expect(get(id)).not.toHaveProperty('sources');
    }
    expect(get('formats')).toMatchObject({
      modalities: { input: ['text', 'image/jpeg', 'image/png'] },
      specs: { image: { generation: true } },
    });
    expect(get('conflict')).toMatchObject({
      license: 'MIT AND Apache-2.0',
      open_weights: true,
      limit: { output: 65536 },
      sources: [{ fields: ['/modalities/input'] }],
    });
    expect(get('access')).not.toHaveProperty('license');
    expect(get('other')).not.toHaveProperty('license');
    expect(get('other').sources).toMatchObject([
      { fields: ['/modalities/input', '/open_weights'] },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
