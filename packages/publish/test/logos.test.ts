import {
  loadLobeHubIconSlugs,
  loadUpstreamIconSlugs,
} from '@lmspeed/models-core';
import { expect, it } from 'vitest';
import {
  artifacts,
  deploymentMetadata,
  logoIndex,
  logoPath,
  sanitizeSvg,
} from '../src/index';
import { normalizeUpstreamSvg } from '../src/logos';

it('user receives one safe SVG per used icon and can reuse it across catalog entities', () => {
  // Given OpenAI publishes both a canonical model and a provider listing.
  // When a consumer looks up their logos and the fallback.
  const path = '/v2/logos/openai.svg';
  // Then all three entities resolve to one asset with source and integrity metadata.
  expect(logoIndex.developers.openai).toBe(path);
  expect(logoIndex.models['openai/gpt-5']).toBe(path);
  expect(logoIndex.providers.openai).toBe(path);
  expect(logoIndex.icons[path]).toMatchObject({
    source: '@lobehub/icons-static-svg',
    license: 'MIT',
    sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(artifacts.logos.openai).toContain('<svg');
  expect(artifacts.logos.default).toContain('<svg');
});

it('user cannot receive scripts, event handlers or remote SVG resources', () => {
  // Given independently displayed SVG resources and hostile candidate markup.
  // When SVG safety validation runs before build output.
  const safe =
    '<svg xmlns="http://www.w3.org/2000/svg"><path fill="currentColor" d="M0 0"/></svg>';
  // Then scripts and resources are refused, while monochrome color becomes fixed.
  expect(sanitizeSvg(safe)).toContain('#111827');
  for (const input of [
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="x"/>',
    '<svg><use href="https://example.org/a"/></svg>',
    '<svg><path fill="url(https://example.org/a)"/></svg>',
  ])
    expect(() => sanitizeSvg(input)).toThrow('Unsafe SVG resource');
});

it('user can trace an emitted catalog to its build commit', () => {
  // Given the catalog has been compiled from the stage's TOML source.
  const metadata = deploymentMetadata();
  // When the release records its identity and verifies explicit commit overrides.
  const commit = 'a'.repeat(40);
  const pinned = deploymentMetadata(commit);
  // Then both records identify the same data and invalid commit IDs are rejected.
  expect(metadata).toMatchObject({
    schemaVersion: 2,
    commit: expect.stringMatching(/^[a-f0-9]{40}$/),
    buildHash: artifacts.api.buildHash,
    counts: artifacts.api.counts,
    builtAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
  });
  expect(pinned.commit).toBe(commit);
  expect(pinned.buildHash).toBe(metadata.buildHash);
  expect(() => deploymentMetadata('invalid')).toThrow('Invalid build commit');
});

it('user sees each used LobeHub form and broad coverage in the public logo index', () => {
  // Given a built catalog with LobeHub and models.dev icons.
  // When a consumer reads the logo index.
  const { providers, models, variants, icons } = logoIndex;
  // Then the base URL stays stable, variants have attribution, and most entries have logos.
  expect(providers.alibaba).toBe('/v2/logos/alibabacloud.svg');
  expect(variants.deepseek).toMatchObject({
    mono: '/v2/logos/deepseek.svg',
    color: '/v2/logos/deepseek-color.svg',
    text: '/v2/logos/deepseek-text.svg',
  });
  expect(icons['/v2/logos/deepseek-color.svg']).toMatchObject({
    source: '@lobehub/icons-static-svg',
    variant: 'color',
  });
  for (const [records, minimum] of [
    [providers, 0.95],
    [models, 0.9],
  ] as const) {
    const urls = Object.values(records);
    expect(
      urls.filter((url) => url !== '/v2/logos/default.svg').length /
        urls.length,
    ).toBeGreaterThanOrEqual(minimum);
  }
});

it('user sees monochrome marks against a white tile and retains multicolor paint', () => {
  // Given upstream logos with monochrome CSS and a white foreground over a colored background.
  const mono =
    '<?xml version="1.0"?><!DOCTYPE svg><!-- Generated --><svg width="32" height="24"><metadata>https://example.org/metadata</metadata><style>.a{fill: rgb(255,255,255); stroke: white}</style><path class="a" stroke="#fff" d="M0 0"/></svg>';
  const color =
    '<svg viewBox="0 0 24 24"><rect width="24" height="24" fill="#34ac6f"/><path fill="#ffffff" d="M0 0"/></svg>';
  // When the SVGs are normalized and published.
  const normalized = normalizeUpstreamSvg(mono);
  // Then white monochrome ink becomes visible and the multicolor mark stays intact.
  expect(normalized).toContain('viewBox="0 0 32 24"');
  expect(normalized).toContain('.a{fill: #111827; stroke: #111827}');
  expect(normalized).toContain('stroke="#111827"');
  expect(normalized).not.toMatch(/<!DOCTYPE|<\?xml|<!--|<metadata/i);
  expect(normalizeUpstreamSvg(color)).toBe(`${color}\n`);
});

it('user receives no active or oversized upstream SVGs and retains local gradient references', () => {
  // Given hostile SVGs and a LobeHub-style gradient with a local reference.
  const dangerous = [
    '<svg viewBox="0 0 1 1"><image href="image.png"/></svg>',
    '<svg viewBox="0 0 1 1"><metadata><script/></metadata></svg>',
    '<svg viewBox="0 0 1 1"><a href="#local"/></svg>',
    '<svg viewBox="0 0 1 1"><use href="&#x23;local"/></svg>',
    '<svg viewBox="0 0 1 1" onfocus="x"/>',
    '<svg viewBox="0 0 1 1"><style>@import "relative.css";</style></svg>',
    '<svg viewBox="0 0 1 1"><use href="javascript:x"/></svg>',
    '<svg viewBox="0 0 1 1"><style>path{fill:url(data:x)}</style></svg>',
    '<svg viewBox="0 0 1 0"/>',
    `<svg viewBox="0 0 1 1"><desc>${'x'.repeat(103_000)}</desc></svg>`,
  ];
  const gradient =
    '<svg viewBox="0 0 24 24"><defs><linearGradient id="g"><stop stop-color="#0ab"/></linearGradient></defs><path fill="url(#g)" d="M0 0"/></svg>';
  // When the importer prepares the assets.
  // Then only the local gradient is retained and its paint is preserved.
  for (const input of dangerous)
    expect(() => normalizeUpstreamSvg(input)).toThrow();
  expect(normalizeUpstreamSvg(gradient)).toBe(`${gradient}\n`);
  expect(
    sanitizeSvg(gradient.replace('fill="url(#g)"', 'fill=\'url("#g")\'')),
  ).toContain('url("#g")');
});

it('user receives every vendored SVG once with no LobeHub collisions or unused files', () => {
  // Given the built logo index and the checked-in upstream SVGs.
  const lobeHub = loadLobeHubIconSlugs();
  const upstream = [...loadUpstreamIconSlugs()];
  // When the user compares the checked-in assets with the icons used by entities.
  const urls = new Set([
    ...Object.values(logoIndex.models),
    ...Object.values(logoIndex.providers),
    ...Object.values(logoIndex.developers),
  ]);
  const published = [...urls].filter(
    (url) => logoIndex.icons[url].source === 'anomalyco/models.dev',
  );
  // Then each vendored file is represented once, resolves safely, and has no packaged equivalent.
  expect(upstream.filter((slug) => lobeHub.has(slug))).toEqual([]);
  expect(published.sort()).toEqual(
    upstream.map((slug) => logoPath(slug)).sort(),
  );
  expect(
    new Set(published.map((url) => logoIndex.icons[url].sha256)).size,
  ).toBe(upstream.length);
});
