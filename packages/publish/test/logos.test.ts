import { expect, it } from 'vitest';
import {
  artifacts,
  deploymentMetadata,
  logoIndex,
  sanitizeSvg,
} from '../src/index';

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
  expect(Object.keys(artifacts.logos).length).toBeLessThan(150);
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
