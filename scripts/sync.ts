import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadUpstreamIconSlugs, parseToml } from '../packages/core/src/index';
import {
  measureModelsDevCoverage,
  readUpstreamState,
  serializeUpstreamState,
  type UpstreamState,
} from './catalog-coverage';
import { planLogoSync, planSync, type SyncPatch } from './sync-lib';
import { importUpstreamCatalog } from './upstream-catalog';

const statePath = '.sync/upstream-state.json';
const coveragePath = 'coverage/models-dev.json';
const managed = [
  'developers',
  'models',
  'providers',
  'aliases.toml',
  'logos',
  statePath,
  coveragePath,
];
const root = process.cwd();

function git(args: string[], input?: string, index?: string): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
    maxBuffer: 128 * 1024 * 1024,
  });
}

function buildPatch(
  head: string,
  base: UpstreamState,
  incoming: UpstreamState,
  current: ReadonlyMap<string, string>,
  patch: SyncPatch,
  currentLogos: ReadonlyMap<string, string>,
  incomingLogos: ReadonlyMap<string, string>,
  mappedLogos: ReadonlySet<string>,
) {
  const projected = new Map(current);
  const state = {
    ...(patch.complete ? incoming : base),
    files: { ...base.files },
  };
  if (patch.recordLmspeedRevision)
    state.lmspeedSpecHash = incoming.lmspeedSpecHash;
  const files = new Map<string, string | undefined>();
  for (const { path, before, after, baseline } of patch.changes) {
    if (baseline) state.files[path] = baseline;
    else delete state.files[path];
    if (after !== before) {
      files.set(path, after);
      if (after === undefined) projected.delete(path);
      else projected.set(path, after);
    }
  }
  const referenced = new Set(mappedLogos);
  for (const [path, text] of projected) {
    if (path === 'aliases.toml' || /^providers\/[^/]+\/models\//.test(path))
      continue;
    const { icon } = parseToml(text);
    if (typeof icon === 'string') referenced.add(icon);
  }
  const logos = planLogoSync(
    base.logos ?? {},
    currentLogos,
    incomingLogos,
    referenced,
  );
  for (const [path, value] of logos.files) files.set(path, value);
  if (
    !patch.changes.length &&
    !patch.recordLmspeedRevision &&
    !logos.files.size &&
    JSON.stringify(logos.baseline) === JSON.stringify(base.logos ?? {})
  ) {
    return { diff: '', review: logos.review };
  }
  if (base.logos || Object.keys(logos.baseline).length) {
    state.logos = Object.fromEntries(Object.entries(logos.baseline).sort());
  } else delete state.logos;
  files.set(statePath, serializeUpstreamState(state));
  const coverage = measureModelsDevCoverage(root, state, (file) => {
    const text = projected.get(file);
    return text === undefined ? undefined : parseToml(text);
  });
  const extraModels = [...projected.keys()]
    .filter(
      (file) => file.startsWith('models/') && !state.files[file]?.modelsDev,
    )
    .map((file) => file.slice(7, -5))
    .sort();
  const ratio = ({
    upstream,
    covered,
  }: {
    upstream: number;
    covered: number;
  }) => (upstream ? covered / upstream : 0);
  const report = {
    ...JSON.parse(readFileSync(join(root, coveragePath), 'utf8')),
    ...(patch.complete ? { normalization, ambiguousAliases } : {}),
    baselineCommit: state.modelsDevCommit,
    ...coverage,
    developerCoverage: ratio(coverage.counts.developers),
    modelCoverage: ratio(coverage.counts.models),
    providerCoverage: ratio(coverage.counts.providers),
    providerModelCoverage: ratio(coverage.counts.providerModels),
    fieldCoverage: ratio(coverage.counts.fields),
    supersetAchieved:
      !coverage.missingFiles.length &&
      !coverage.missingFields.length &&
      extraModels.length > 0,
    extraModels,
    upstreamLogoAssets: Object.keys(state.logos ?? {}).length,
  };
  files.set(coveragePath, `${JSON.stringify(report, null, 2)}\n`);

  // An alternate index generates the proposal without changing the worktree or staging area.
  const stage = mkdtempSync(join(tmpdir(), 'catalog-patch-'));
  try {
    const index = join(stage, 'index');
    git(['read-tree', head], undefined, index);
    const additions = [...files].filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    const paths = additions.map(([, value], index) => {
      const file = join(stage, String(index));
      writeFileSync(file, value);
      return file;
    });
    const hashes = git(
      ['hash-object', '-w', '--no-filters', '--stdin-paths'],
      `${paths.join('\n')}\n`,
    )
      .trim()
      .split('\n');
    const entries = [
      ...additions.map(([path], index) => `100644 ${hashes[index]}\t${path}\0`),
      ...[...files].flatMap(([path, value]) =>
        value === undefined ? [`0 ${'0'.repeat(40)}\t${path}\0`] : [],
      ),
    ];
    git(['update-index', '-z', '--index-info'], entries.join(''), index);
    const diff = git(
      [
        'diff',
        '--cached',
        '--binary',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        head,
        '--',
      ],
      undefined,
      index,
    );
    return { diff, review: logos.review };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const { values } = parseArgs({
  options: { out: { type: 'string', default: 'sync-patches' } },
});
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length)
  throw new Error(`Sync output directory must be empty: ${out}`);

const head = git(['rev-parse', 'HEAD']).trim();
if (git(['status', '--porcelain', '--untracked-files=all', '--', ...managed]))
  throw new Error(
    'Commit catalog edits before generating synchronization patches',
  );
const current = new Map(
  git([
    'ls-tree',
    '-r',
    '--name-only',
    '-z',
    head,
    '--',
    ...managed.slice(0, 4),
  ])
    .split('\0')
    .filter((file) => file.endsWith('.toml'))
    .map((file) => [file, readFileSync(join(root, file), 'utf8')]),
);
const base = readUpstreamState(root);
const {
  state: incoming,
  normalization,
  ambiguousAliases,
  drafts,
  logos: incomingLogos,
} = await importUpstreamCatalog(
  process.env.MODELS_DEV_SOURCE,
  process.env.MODEL_SPECS_SOURCE,
);
const comments = new Map(
  [...drafts].map(([file, { comments }]) => [file, comments]),
);
const currentLogos = new Map(
  [...loadUpstreamIconSlugs(root)].map((slug) => [
    slug,
    readFileSync(join(root, 'logos', 'upstream', `${slug}.svg`), 'utf8'),
  ]),
);
const mappingPath = join(root, 'logos', 'mapping.json');
const mapping = existsSync(mappingPath)
  ? (JSON.parse(readFileSync(mappingPath, 'utf8')) as Record<
      string,
      Record<string, string>
    >)
  : {};
const mappedLogos = new Set(
  Object.values(mapping).flatMap((entries) => Object.values(entries)),
);
const patches = planSync(
  base.files,
  current,
  incoming.files,
  comments,
  base.lmspeedSpecHash !== incoming.lmspeedSpecHash,
);
if (
  !patches.some(({ safe }) => safe) &&
  (currentLogos.size || incomingLogos.size)
) {
  patches.unshift({
    target: 'catalog',
    safe: true,
    changes: [],
    complete: !patches.length,
    body: 'Routine logo synchronization.\n',
  });
}
let emitted = 0;
for (const patch of patches) {
  const { diff, review } = buildPatch(
    head,
    base,
    incoming,
    current,
    patch,
    currentLogos,
    incomingLogos,
    mappedLogos,
  );
  if (!diff) {
    for (const reason of review) console.warn(reason);
    continue;
  }
  const safe = patch.safe && !review.length;
  const target = patch.safe && !safe ? 'review-logos' : patch.target;
  const dir = join(out, `sync-${target}`);
  mkdirSync(dir);
  writeFileSync(join(dir, 'changes.patch'), diff);
  writeFileSync(join(dir, 'target'), `${target}\n`);
  writeFileSync(join(dir, 'safe'), `${safe}\n`);
  writeFileSync(join(dir, 'base'), `${head}\n`);
  writeFileSync(join(dir, 'report.md'), [patch.body, ...review].join('\n'));
  if (patch.details) writeFileSync(join(dir, 'details.md'), patch.details);
  emitted++;
}
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, `changed=${emitted > 0}\n`);
console.log(JSON.stringify({ patches: emitted }));
