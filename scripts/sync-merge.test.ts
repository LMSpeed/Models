import { expect, it } from 'vitest';
import { hashText } from '../packages/core/src/index';
import { mergeCatalogFile, planLogoSync, planSync } from './sync-lib';

it('user gets an upstream-only update and keeps their comment header', () => {
  // Given a checked-in file with reordered fields and a human comment.
  const base = { schema: 2, name: 'Before' };
  const current =
    '# Verified upstream pricing\n\nname = "Before"\nschema = 2\n';
  // When the upstream name changes.
  const result = mergeCatalogFile(base, current, { schema: 2, name: 'After' });
  // Then the new file retains the leading comment and updates the name.
  expect(result).toEqual({
    text: '# Verified upstream pricing\n\nname = "After"\nschema = 2\n',
    conflicts: [],
  });
});

it('user keeps an edited file byte for byte while upstream is unchanged', () => {
  // Given a human edit and the previous import.
  const base = { schema: 2, name: 'Upstream' };
  const text = 'schema = 2\nname = "Human" # intentional\n';
  // When upstream returns the same semantic value.
  const result = mergeCatalogFile(base, text, { name: 'Upstream', schema: 2 });
  // Then the sync preserves all formatting and comments.
  expect(result).toEqual({ text, conflicts: [] });
});

it('user sees both competing edits and their ancestor in review', () => {
  // Given a human changed a nested limit and added another field.
  const base = { limit: { output: 100 } };
  const current = '[limit]\noutput = 120\ncontext = 200\n';
  // When upstream changes the same limit.
  const result = mergeCatalogFile(base, current, { limit: { output: 150 } });
  // Then the review evidence identifies the field and preserves the unrelated limit.
  expect(result.conflicts).toEqual([
    { field: ['limit', 'output'], base: 100, current: 120, incoming: 150 },
  ]);
  expect(result.text).toContain('context = 200');
  expect(result.text).toContain('output = 150');
});

it('user gets no rewrite when a human and upstream independently agree', () => {
  // Given a human deleted a catalog entry.
  const base = { name: 'Withdrawn' };
  // When upstream independently removes it.
  const result = mergeCatalogFile(base, undefined, undefined);
  // Then the absent file is preserved and the decision has no conflict.
  expect(result).toEqual({ text: undefined, conflicts: [] });
});

it('user gets one routine patch while a 50 percent deletion and conflicting target go to review', () => {
  // Given two provider listings, a divergent developer and a routine provider update.
  const files = {
    'providers/large/models/first.toml': { value: { name: 'First' }, hash: '' },
    'providers/large/models/second.toml': {
      value: { name: 'Second' },
      hash: '',
    },
    'developers/example.toml': { value: { name: 'Original' }, hash: '' },
    'providers/routine/provider.toml': { value: { name: 'Before' }, hash: '' },
  };
  const current = new Map([
    ['providers/large/models/first.toml', 'name = "First"\n'],
    ['providers/large/models/second.toml', 'name = "Second"\n'],
    ['developers/example.toml', 'name = "Human"\n'],
    ['providers/routine/provider.toml', 'name = "Before"\n'],
  ]);
  // When upstream removes one listing and proposes replacement names.
  const patches = planSync(files, current, {
    'providers/large/models/second.toml':
      files['providers/large/models/second.toml'],
    'developers/example.toml': { value: { name: 'Upstream' }, hash: '' },
    'providers/routine/provider.toml': { value: { name: 'After' }, hash: '' },
  });
  // Then routine changes are batched while the risky targets have separate reasons.
  expect(patches.map(({ target, safe }) => [target, safe])).toEqual([
    ['catalog', true],
    ['review-developer-example', false],
    ['review-provider-large', false],
  ]);
  expect(patches[1].body).toContain('Human');
  expect(patches[2].body).toContain('1 of 2');
});

it('user reviews each provider above the creation limit even when they share a new model', () => {
  // Given two providers that each list eleven variants of the same new model.
  const model = 'models/example/new.toml';
  const incoming = {
    [model]: { value: { name: 'New model' }, hash: '' },
    ...Object.fromEntries(
      ['first', 'second'].flatMap((provider) =>
        Array.from({ length: 11 }, (_, index) => [
          `providers/${provider}/models/variant-${index}.toml`,
          { value: { model: 'example/new' }, hash: '' },
        ]),
      ),
    ),
  };
  const current = new Map(
    ['first', 'second'].map((provider) => [
      `providers/${provider}/provider.toml`,
      'name = "Provider"\n',
    ]),
  );
  current.set('developers/example.toml', 'name = "Example"\n');
  // When the sync evaluates both provider inventories independently.
  const patches = planSync({}, current, incoming);
  // Then each provider gets its own review and the shared model can land separately.
  expect(patches.map(({ target }) => target)).toEqual([
    'catalog',
    'review-provider-first',
    'review-provider-second',
  ]);
  expect(patches[0].changes.map(({ path }) => path)).toEqual([model]);
  expect(patches[1].changes.map(({ path }) => path)).toEqual([
    model,
    ...Object.keys(incoming)
      .filter((path) => path.startsWith('providers/first/'))
      .sort(),
  ]);
  expect(patches[2].body).toContain('Creates 11 provider models');
});

it('user reviews canonical model deletion with the listing that referenced it', () => {
  // Given an existing model and its listing, with a second provider listing unaffected.
  const value = { name: 'Example' };
  const deleted = 'models/example/model.toml';
  const changed = 'providers/example/models/model.toml';
  const retained = 'providers/example/models/other.toml';
  const base = {
    [deleted]: { value, hash: '' },
    [changed]: { value: { model: 'example/model' }, hash: '' },
    [retained]: { value, hash: '' },
  };
  const current = new Map([
    [deleted, 'name = "Example"\n'],
    [changed, 'model = "example/model"\n'],
    [retained, 'name = "Example"\n'],
  ]);
  // When upstream removes the canonical record and changes the listing to standalone.
  const patches = planSync(base, current, {
    [changed]: { value, hash: '' },
    [retained]: base[retained],
  });
  // Then the manual-review branch carries the reference update as well as the deletion.
  expect(patches.map(({ target }) => target)).toEqual([
    'catalog',
    'review-developer-example',
  ]);
  expect(patches[1].changes.map(({ path }) => path)).toEqual([
    deleted,
    changed,
  ]);
  expect(patches[1].body).toContain(`Deletes ${deleted}`);
});

it('user gets no patch when an upstream source only refreshes its check date', () => {
  // Given a model containing a verified official source.
  const path = 'models/example/model.toml';
  const base = {
    [path]: {
      hash: 'before',
      value: {
        sources: [
          { url: 'https://example.com/specs', checked_at: '2026-11-01' },
        ],
      },
    },
  };
  const current = new Map([
    [
      path,
      '[[sources]]\nurl = "https://example.com/specs"\nchecked_at = "2026-11-01"\n',
    ],
  ]);
  // When the source has the same details and a newer verification date.
  const incoming = {
    [path]: {
      hash: 'after',
      value: {
        sources: [
          { url: 'https://example.com/specs', checked_at: '2026-12-01' },
        ],
      },
    },
  };
  // Then sync emits no update for either the TOML or its baseline.
  expect(planSync(base, current, incoming)).toEqual([]);
});

it.each([
  'models/example/main.toml',
  'developers/example.toml',
  'aliases.toml',
])(
  'user keeps the previous LMSpeed revision while %s awaits review',
  (file) => {
    // Given a human revision of a model, developer, or alias shared by the data sources.
    const base = { [file]: { value: { name: 'example/original' }, hash: '' } };
    const current = new Map([
      [file, 'name = "example/curated"\n'],
      ['models/example/revised.toml', 'name = "Revised"\n'],
    ]);
    // When a new LMSpeed revision proposes a conflicting replacement for the same record.
    const patches = planSync(
      base,
      current,
      {
        [file]: { value: { name: 'example/revised' }, hash: '' },
      },
      new Map(),
      true,
    );
    // Then there is only a review proposal; no standalone revision acknowledgment can land.
    expect(
      patches.map(({ safe, changes }) => [
        safe,
        changes.map(({ path }) => path),
      ]),
    ).toEqual([[false, [file]]]);
  },
);

it('user receives new and updated upstream logos while edited and unreferenced assets are handled safely', () => {
  // Given a previous import, a maintainer's edited SVG, and current upstream assets.
  const svg = (color: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="${color}"/></svg>\n`;
  const original = svg('#123456');
  const revised = svg('#246810');
  const edited = svg('#abcdef');
  const current = new Map([
    ['existing', original],
    ['maintained', edited],
    ['obsolete', original],
  ]);
  const base = Object.fromEntries(
    [...current.keys()].map((slug) => [slug, hashText(original)]),
  );
  const incoming = new Map([
    ['new-lab', revised],
    ['existing', revised],
    ['maintained', revised],
    ['orphan', revised],
    ['openai', revised],
  ]);
  // When the sync bot prepares assets for the projected catalog.
  const patch = planLogoSync(
    base,
    current,
    incoming,
    new Set(['new-lab', 'existing', 'maintained', 'openai']),
  );
  // Then it applies upstream changes and reports the conflicting human edit.
  expect(Object.fromEntries(patch.files)).toEqual({
    'logos/upstream/existing.svg': revised,
    'logos/upstream/new-lab.svg': revised,
    'logos/upstream/obsolete.svg': undefined,
  });
  expect(patch.baseline).toEqual({
    existing: hashText(revised),
    maintained: hashText(original),
    'new-lab': hashText(revised),
  });
  expect(patch.review).toEqual([
    'logos/upstream/maintained.svg has local edits that differ from the incoming logo.',
  ]);
});

it('user retains a curated catalog icon when the upstream icon also changes', () => {
  // Given the catalog references a human-selected logo for an upstream entity.
  const base = { name: 'Example', icon: 'legacy' };
  const current = 'name = "Example"\nicon = "openai"\n';
  // When sync sees a replacement asset upstream.
  const result = mergeCatalogFile(base, current, {
    ...base,
    icon: 'replacement',
  });
  // Then the curated icon remains selected and the proposal records the disagreement.
  expect(result.text).toBe(current);
  expect(result.conflicts).toEqual([
    {
      field: ['icon'],
      base: 'legacy',
      current: 'openai',
      incoming: 'replacement',
    },
  ]);
});
