import {
  canonicalJson,
  hashText,
  isRecord,
  leadingTomlComments,
  loadLobeHubIconSlugs,
  parseToml,
  serializeToml,
} from '../packages/core/src/index';
import type { UpstreamState } from './catalog-coverage';

type Value = Record<string, unknown>;
type BaselineFiles = UpstreamState['files'];

interface Conflict {
  field: string[];
  base: unknown;
  current: unknown;
  incoming: unknown;
}

function same(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function unionKeys(...records: Value[]): string[] {
  return [...new Set(records.flatMap(Object.keys))].sort();
}

function own(value: Value, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

function propose(
  base: unknown,
  current: unknown,
  incoming: unknown,
  field: string[],
  conflicts: Conflict[],
): unknown {
  if (same(current, incoming) || same(base, incoming)) return current;
  if (same(base, current)) return incoming;
  if (isRecord(base) && isRecord(current) && isRecord(incoming)) {
    return Object.fromEntries(
      unionKeys(base, current, incoming).flatMap((key) => {
        const merged = propose(
          own(base, key),
          own(current, key),
          own(incoming, key),
          [...field, key],
          conflicts,
        );
        return merged === undefined ? [] : [[key, merged]];
      }),
    );
  }
  conflicts.push({ field, base, current, incoming });
  return field.length === 1 && field[0] === 'icon' ? current : incoming;
}

export function mergeCatalogFile(
  base: Value | undefined,
  text: string | undefined,
  incoming: Value | undefined,
  initialComments = '',
): { text: string | undefined; conflicts: Conflict[] } {
  const current = text === undefined ? undefined : parseToml(text);
  const conflicts: Conflict[] = [];
  const next = propose(base, current, incoming, [], conflicts) as
    | Value
    | undefined;
  // File-level divergence always needs review, even if its fields can be combined.
  if (
    !conflicts.length &&
    !same(base, incoming) &&
    !same(base, current) &&
    !same(current, incoming)
  ) {
    conflicts.push({ field: [], base, current, incoming });
  }
  if (same(next, current)) return { text, conflicts };
  const header = leadingTomlComments(text ?? initialComments);
  return {
    text:
      next === undefined
        ? undefined
        : `${header && !header.endsWith('\n') ? `${header}\n` : header}${serializeToml(next)}`,
    conflicts,
  };
}

function withoutCheckDates(value: Value): Value {
  if (!Array.isArray(value.sources)) return value;
  return {
    ...value,
    sources: value.sources.map((source) => {
      if (!isRecord(source)) return source;
      const { checked_at: _checkedAt, ...rest } = source;
      return rest;
    }),
  };
}

function baselineChanged(
  base: BaselineFiles[string] | undefined,
  incoming: BaselineFiles[string] | undefined,
): boolean {
  if (same(base, incoming)) return false;
  return (
    !base ||
    !incoming ||
    !same(base.modelsDev, incoming.modelsDev) ||
    !same(withoutCheckDates(base.value), withoutCheckDates(incoming.value))
  );
}

interface Change {
  path: string;
  before: string | undefined;
  after: string | undefined;
  baseline: BaselineFiles[string] | undefined;
  conflicts: Conflict[];
}

interface Target {
  id: string;
  changes: Change[];
  reasons: string[];
}

export interface SyncPatch {
  target: string;
  safe: boolean;
  changes: Change[];
  complete: boolean;
  recordLmspeedRevision?: boolean;
  body: string;
  details?: string;
}

function targetId(path: string): string {
  const [kind, id] = path.split('/');
  if (kind === 'aliases.toml') return 'aliases';
  const prefix = kind === 'providers' ? 'provider' : 'developer';
  const slug = kind === 'developers' ? id.slice(0, -5) : id;
  return slug.length <= 200
    ? `${prefix}-${slug}`
    : `${prefix}-${slug.slice(0, 175)}-${hashText(slug).slice(0, 24)}`;
}

function listing(path: string): boolean {
  return /^providers\/[^/]+\/models\//.test(path);
}

function references(path: string, text: string): string[] {
  if (path.startsWith('models/'))
    return [`developers/${path.split('/')[1]}.toml`];
  if (path === 'aliases.toml')
    return Object.values(parseToml(text)).map((id) => `models/${id}.toml`);
  if (!listing(path)) return [];
  const { model } = parseToml(text);
  return [
    `providers/${path.split('/')[1]}/provider.toml`,
    ...(typeof model === 'string' ? [`models/${model}.toml`] : []),
  ];
}

function show(value: unknown): string {
  const json = value === undefined ? '(absent)' : canonicalJson(value);
  return json.length > 450 ? `${json.slice(0, 450)}…` : json;
}

function riskReasons(
  target: Target,
  providerTotals: Map<string, number>,
): string[] {
  const reasons: string[] = [];
  let created = 0;
  let deleted = 0;
  for (const change of target.changes) {
    if (
      change.before === undefined &&
      change.after !== undefined &&
      listing(change.path)
    )
      created++;
    if (change.after === undefined && change.before !== undefined) {
      if (listing(change.path)) deleted++;
      else reasons.push(`Deletes ${change.path}.`);
    }
    for (const { field, base, current, incoming } of change.conflicts) {
      reasons.push(
        `Three-way conflict in ${change.path}${field.length ? ` at ${field.join('.')}` : ''}.\n` +
          `  Base: ${show(base)}\n  Current: ${show(current)}\n  Incoming: ${show(incoming)}`,
      );
    }
  }
  const total = providerTotals.get(target.id) ?? 0;
  if (created > 10)
    reasons.push(`Creates ${created} provider models (limit 10).`);
  if (deleted > 5)
    reasons.push(`Deletes ${deleted} provider models (limit 5).`);
  if (deleted > 0 && deleted * 2 >= total)
    reasons.push(
      `Deletes ${deleted} of ${total} provider models (must be below 50%).`,
    );
  return reasons;
}

function makePatch(
  target: string,
  groups: Target[],
  changeCount: number,
): SyncPatch {
  const safe = target === 'catalog';
  const lines = [
    safe
      ? 'Routine catalog synchronization.'
      : 'Manual review is required before merging this upstream proposal.',
  ];
  for (const group of groups) {
    lines.push('', `### ${group.id}`, '');
    const counts = { Added: 0, Updated: 0, Deleted: 0, 'Baseline only': 0 };
    for (const { before, after } of group.changes) {
      if (before === after) counts['Baseline only']++;
      else if (before === undefined) counts.Added++;
      else if (after === undefined) counts.Deleted++;
      else counts.Updated++;
    }
    lines.push(
      Object.entries(counts)
        .map(([label, count]) => `${label} ${count}`)
        .join(' · '),
    );
    for (const reason of group.reasons)
      lines.push('', '~~~text', reason, '~~~');
    if (!safe) {
      lines.push(
        '',
        ...group.changes.slice(0, 20).map(({ path }) => `- \`${path}\``),
      );
      if (group.changes.length > 20)
        lines.push('- See Files changed for the full list.');
    }
  }
  const changes = groups.flatMap((group) => group.changes);
  const body = lines.join('\n');
  // GitHub limits PR bodies to 65,536 characters.
  return {
    target,
    safe,
    changes,
    complete: changes.length === changeCount,
    ...(body.length > 60_000
      ? {
          body: `${body.slice(0, 60_000)}\n~~~\n\nSee details.md in the workflow artifact for the full report.\n`,
          details: `${body}\n`,
        }
      : { body: `${body}\n` }),
  };
}

export function planSync(
  base: BaselineFiles,
  current: ReadonlyMap<string, string>,
  incoming: BaselineFiles,
  initialComments: ReadonlyMap<string, string | undefined> = new Map(),
  lmspeedRevisionChanged = false,
): SyncPatch[] {
  const targets = new Map<string, Target>();
  const changes = new Map<string, Change>();
  for (const path of unionKeys(base, incoming)) {
    if (!baselineChanged(base[path], incoming[path])) continue;
    const before = current.get(path);
    const result = mergeCatalogFile(
      base[path]?.value,
      before,
      incoming[path]?.value,
      initialComments.get(path),
    );
    const change = {
      path,
      before,
      after: result.text,
      baseline: incoming[path],
      conflicts: result.conflicts,
    };
    changes.set(path, change);
    const id = targetId(path);
    const target = targets.get(id) ?? { id, changes: [], reasons: [] };
    target.changes.push(change);
    targets.set(id, target);
  }

  const providerTotals = new Map<string, number>();
  for (const path of current.keys()) {
    if (!listing(path)) continue;
    const id = targetId(path);
    providerTotals.set(id, (providerTotals.get(id) ?? 0) + 1);
  }
  for (const target of targets.values())
    target.reasons = riskReasons(target, providerTotals);

  // A changed reference can depend on an addition, and a deletion can
  // depend on updates to its existing references. Keep each review branch
  // self-contained while letting independent prerequisites ship routinely.
  const dependencies = new Map<string, Set<string>>();
  function require(from: string, to: string) {
    const id = targetId(from);
    const dependency = targetId(to);
    if (id === dependency) return;
    const required = dependencies.get(id) ?? new Set<string>();
    required.add(dependency);
    dependencies.set(id, required);
  }
  const hasDeletion = [...changes.values()].some(
    ({ before, after }) => before !== undefined && after === undefined,
  );
  const paths = new Set([...current.keys(), ...changes.keys()]);
  for (const path of paths) {
    const change = changes.get(path);
    const before = current.get(path);
    const after = change ? change.after : before;
    if (after === before && !hasDeletion) continue;
    const beforeRefs = new Set(
      before === undefined ? [] : references(path, before),
    );
    const afterRefs = new Set(
      after === undefined ? [] : references(path, after),
    );
    for (const ref of afterRefs) {
      if (beforeRefs.has(ref) || current.has(ref)) continue;
      if (changes.get(ref)?.after !== undefined) require(path, ref);
      else
        targets
          .get(targetId(path))
          ?.reasons.push(
            `New reference from ${path} to missing ${ref} needs manual resolution.`,
          );
    }
    for (const ref of beforeRefs) {
      const dependency = changes.get(ref);
      if (
        !dependency ||
        dependency.after !== undefined ||
        dependency.before === undefined
      )
        continue;
      if (afterRefs.has(ref))
        targets
          .get(targetId(ref))
          ?.reasons.push(
            `Retained reference from ${path} to ${ref} needs manual resolution.`,
          );
      else require(ref, path);
    }
  }

  const ordered = [...targets.values()].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  function prerequisites(id: string): Set<string> {
    const visited = new Set([id]);
    for (const next of visited)
      for (const dependency of dependencies.get(next) ?? [])
        visited.add(dependency);
    return visited;
  }

  const routine: Target[] = [];
  const review: SyncPatch[] = [];
  for (const target of ordered) {
    const required = prerequisites(target.id);
    if (target.reasons.length) {
      review.push(
        makePatch(
          `review-${target.id}`,
          ordered.filter(({ id }) => required.has(id)),
          changes.size,
        ),
      );
    } else if (![...required].some((id) => targets.get(id)?.reasons.length)) {
      routine.push(target);
    }
  }
  const catalog = makePatch('catalog', routine, changes.size);
  if (lmspeedRevisionChanged && !catalog.complete) {
    const included = new Set(catalog.changes.map(({ path }) => path));
    // Only providers are independent of the LMSpeed export. Include even
    // changes held back by dependencies when deciding whether it is consumed.
    if (
      [...changes.keys()].every(
        (path) => path.startsWith('providers/') || included.has(path),
      )
    ) {
      catalog.recordLmspeedRevision = true;
      catalog.body +=
        '\nRecord the consumed LMSpeed revision independently of pending provider changes.\n';
    }
  }
  return routine.length || catalog.recordLmspeedRevision
    ? [catalog, ...review]
    : review;
}

export function planLogoSync(
  base: NonNullable<UpstreamState['logos']>,
  current: ReadonlyMap<string, string>,
  incoming: ReadonlyMap<string, string>,
  referenced: ReadonlySet<string>,
) {
  const files = new Map<string, string | undefined>();
  const baseline = { ...base };
  const review: string[] = [];
  const lobeHub = loadLobeHubIconSlugs();
  for (const slug of new Set([
    ...current.keys(),
    ...incoming.keys(),
    ...Object.keys(base),
  ])) {
    const before = current.get(slug);
    const previousHash = Object.hasOwn(base, slug) ? base[slug] : undefined;
    const unchanged =
      (before === undefined ? undefined : hashText(before)) === previousHash;
    const path = `logos/upstream/${slug}.svg`;

    if (!referenced.has(slug) || lobeHub.has(slug)) {
      if (unchanged) {
        if (before !== undefined) files.set(path, undefined);
        delete baseline[slug];
      } else if (before !== undefined) {
        review.push(
          `${path} has local edits and needs manual resolution because the catalog no longer uses it.`,
        );
      }
      continue;
    }
    const after = incoming.get(slug);
    if (after === undefined) continue;
    if (before === after || unchanged) {
      if (before !== after) files.set(path, after);
      baseline[slug] = hashText(after);
    } else if (before === undefined || hashText(after) !== previousHash) {
      review.push(
        `${path} has local edits that differ from the incoming logo.`,
      );
    }
  }
  return { files, baseline, review };
}
