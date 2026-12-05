import type {
  ResolvedModelV2,
  ResolvedProviderModelV2,
  ResolvedProviderV2,
} from '@lmspeed/models-core';
import {
  booleanText,
  detailPath,
  developerId,
  displayNumber,
  entityMonogram,
  formatCost,
  type Locale,
  localePath,
  messages,
  missing,
  modelPath,
  parametersText,
  providerPath,
  publicLink,
  type SearchItem,
  squareLogoTone,
  squareLogoUrl,
} from './catalogue';
import { element } from './element';
import {
  colorIcons,
  monoIcons,
  plateIcons,
  plateSlugs,
} from './search-controls';
import { setupFilter, setupTable } from './table-controls';

const escapeHtml = (value: string | number) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character] ?? character,
  );

function link(label: string, href: string, className = '') {
  return `<a class="${className}" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}

function logo(icon: string | undefined, name: string) {
  const src = squareLogoUrl(icon, colorIcons);
  if (!src)
    return `<span class="logo logo-monogram" aria-hidden="true">${escapeHtml(entityMonogram(name))}</span>`;
  const tone = squareLogoTone(icon, monoIcons, plateIcons);
  return `<span class="logo" data-tone="${tone}" aria-hidden="true"><img src="${escapeHtml(src)}" width="16" height="16" alt="" loading="lazy"></span>`;
}

type LogoIndex = typeof import('@lmspeed/models-publish').logoIndex;
let logoIndexPromise: Promise<LogoIndex> | undefined;

function loadLogoIndex() {
  logoIndexPromise ??= fetch('/logos.json')
    .then((response) => {
      if (!response.ok) throw new Error('Logo index unavailable');
      return response.json() as Promise<LogoIndex>;
    })
    .catch((error) => {
      logoIndexPromise = undefined;
      throw error;
    });
  return logoIndexPromise;
}

export async function renderLogoVariants(icon: string, locale: Locale) {
  const { variants, icons } = await loadLogoIndex();
  if (!Object.hasOwn(variants, icon)) return '';
  const t = messages[locale];
  const cards = (
    ['color', 'mono', 'text', 'text-cn', 'brand', 'brand-color'] as const
  ).flatMap((variant) => {
    const path = variants[icon][variant];
    if (!path) return [];
    const { icon: slug, source } = icons[path];
    const square = variant === 'color' || variant === 'mono';
    const isMonoVariant =
      variant === 'text' ||
      variant === 'text-cn' ||
      variant === 'brand' ||
      (variant === 'mono' &&
        (source === '@lobehub/icons-static-svg' || monoIcons.has(icon)));
    const previewTone = isMonoVariant
      ? 'mono'
      : plateSlugs.has(slug)
        ? 'plate'
        : 'color';
    return [
      `<li class="logo-variant">
        <div class="logo-preview${square ? ' logo-preview-square' : ''}" data-tone="${previewTone}"><img src="${escapeHtml(path)}" alt=""></div>
        <div class="logo-variant-meta">
          <strong>${escapeHtml(t.logoVariants[variant])}</strong>
          <code>${escapeHtml(slug)}</code>
          ${source === 'anomalyco/models.dev' ? '<small>models.dev (MIT)</small>' : ''}
        </div>
        <div class="logo-variant-actions">
          <button class="button" type="button" data-copy="${escapeHtml(new URL(path, location.origin).href)}" data-copy-label="${escapeHtml(t.copyUrl)}">${escapeHtml(t.copyUrl)}</button>
          <a href="${escapeHtml(path)}" target="_blank" rel="noopener" aria-label="${escapeHtml(t.openSvg)}">SVG</a>
        </div>
      </li>`,
    ];
  });
  return cards.length
    ? section(t.logos, `<ul class="logo-variants">${cards.join('')}</ul>`)
    : '';
}

function chips(items: string[]) {
  return items.length
    ? `<div class="chips">${items.map((item) => `<span class="chip">${escapeHtml(item)}</span>`).join('')}</div>`
    : missing;
}

function facts(items: [string, string][]) {
  return `<dl class="fact-grid">${items
    .map(
      ([label, value]) =>
        `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`,
    )
    .join('')}</dl>`;
}

function section(heading: string, contents: string) {
  return `<section class="drawer-section"><h3>${escapeHtml(heading)}</h3>${contents}</section>`;
}

function description(value?: string) {
  return value ? `<p class="detail-description">${escapeHtml(value)}</p>` : '';
}

function table(
  headers: [string, string?, ('number' | 'date')?][],
  rows: string[],
  caption: string,
  sortable = false,
) {
  return `<div class="detail-table-scroll" role="region" tabindex="0" aria-label="${escapeHtml(caption)}">
    <table><caption class="sr-only">${escapeHtml(caption)}</caption><thead><tr>${headers
      .map(([label, key, type], index) => {
        const sort = sortable && index === 0 ? ' aria-sort="ascending"' : '';
        const content = key
          ? `<button type="button" data-sort="${key}" data-order="${type ?? ''}">${escapeHtml(label)}<span class="sort-icon" aria-hidden="true">${index === 0 ? '↑' : '↕'}</span></button>`
          : escapeHtml(label);
        return `<th scope="col" class="${type === 'number' ? 'numeric' : ''}"${sort}>${content}</th>`;
      })
      .join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function cell(content: string, value?: string | number, className = '') {
  const attribute =
    value === undefined ? '' : ` data-value="${escapeHtml(value)}"`;
  return `<td class="${className}"${attribute}>${content}</td>`;
}

function resourceLinks(
  resources: { url: string; label?: string; note?: string }[],
) {
  return resources
    .flatMap(({ url, label, note }) => {
      const href = publicLink(url);
      return href
        ? [
            `<li>${link(label ?? new URL(href).hostname, href)}${note ? ` <small>${escapeHtml(note)}</small>` : ''}</li>`,
          ]
        : [];
    })
    .join('');
}

function fieldName(key: string, locale: Locale): string {
  const t = messages[locale];
  const names: Record<string, string> = {
    tools: t.tools,
    reasoning: t.reasoning,
    cache: t.cache,
    input: t.input,
    output: t.output,
    context: t.context,
    text: t.text,
    image: t.modalityImage,
    audio: t.modalityAudio,
    video: t.modalityVideo,
    pdf: t.pdf,
    embedding: t.types.embedding,
    rerank: t.types.reranking,
  };
  return names[key] ?? key.replaceAll('_', ' ');
}

function fieldValue(value: unknown, locale: Locale): string {
  if (typeof value === 'boolean') return booleanText(value, locale);
  if (typeof value === 'number') return displayNumber(value, locale);
  if (typeof value === 'string') return value;
  if (Array.isArray(value))
    return value.map((item) => fieldValue(item, locale)).join(', ');
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(
        ([key, entry]) =>
          `${fieldName(key, locale)} · ${fieldValue(entry, locale)}`,
      )
      .join(' · ');
  }
  return missing;
}

function fieldRows(object: Record<string, unknown>, locale: Locale) {
  return Object.entries(object).map(([key, value]) => {
    if (
      value &&
      typeof value === 'object' &&
      'supported' in value &&
      typeof value.supported === 'boolean'
    ) {
      const { supported, ...fields } = value;
      const details = fieldValue(fields, locale);
      return [
        fieldName(key, locale),
        [booleanText(supported, locale), details].filter(Boolean).join(' · '),
      ] as [string, string];
    }
    return [fieldName(key, locale), fieldValue(value, locale)] as [
      string,
      string,
    ];
  });
}

export function renderModel(
  model: ResolvedModelV2,
  locale: Locale,
  index: SearchItem[],
) {
  const t = messages[locale];
  const limits = model.limit;
  const status = {
    active: t.activeStatus,
    deprecated: t.deprecatedStatus,
    alpha: 'Alpha',
    beta: 'Beta',
  };
  const badges = [
    t.types[model.type],
    model.status && status[model.status],
    model.open_weights === undefined
      ? undefined
      : model.open_weights
        ? t.openWeights
        : t.closed,
    model.license,
  ].filter((value): value is string => Boolean(value));
  const modalities = (direction: 'input' | 'output') =>
    model.modalities[direction]
      .map((value) => fieldName(value, locale))
      .join(', ') || missing;
  const developer = index.find(
    (item) => item.kind === 'developer' && item.id === developerId(model.id),
  );
  const providers = new Map(
    index
      .filter((item) => item.kind === 'provider')
      .map((item) => [item.id, item]),
  );
  const benchmarks = model.benchmarks?.map(
    ({
      name,
      score,
      metric,
      dataset,
      date,
      source,
      version,
      variant,
      harness,
    }) => {
      const href = publicLink(source);
      const notes = [dataset, version, variant, harness]
        .filter(Boolean)
        .join(' · ');
      return `<tr>${cell(href ? link(name, href) : escapeHtml(name))}${cell(escapeHtml(score), undefined, 'numeric')}${cell(escapeHtml(metric ?? missing))}${cell(escapeHtml(notes || missing))}${cell(escapeHtml(date ?? missing), undefined, 'date')}</tr>`;
    },
  );
  const sources = model.sources?.map((source) => ({
    ...source,
    note: [source.checked_at, source.fields?.join(', ')]
      .filter(Boolean)
      .join(' · '),
  }));
  const weights = model.weights?.map((weight) => ({
    ...weight,
    note: [weight.format, weight.quantization].filter(Boolean).join(' · '),
  }));
  const extraLimits = limits
    ? Object.entries(limits).filter(
        ([key]) => !['context', 'input', 'output'].includes(key),
      )
    : [];
  return [
    chips(badges),
    description(model.description),
    `<div class="drawer-links">${developer ? `<a href="${escapeHtml(detailPath(locale, 'developer', developer.id))}">${logo(developer.icon, developer.name)}<span>${escapeHtml(developer.name)}</span></a>` : ''}${link(t.json, modelPath(model.id))}</div>`,
    facts([
      [t.parameters, parametersText(model.parameters, locale)],
      [t.context, displayNumber(limits?.context, locale)],
      [t.maxInput, displayNumber(limits?.input, locale)],
      [t.maxOutput, displayNumber(limits?.output, locale)],
      [t.knowledge, model.knowledge ?? missing],
      [t.released, model.release_date ?? missing],
      [`${t.modalities} · ${t.input}`, modalities('input')],
      [`${t.modalities} · ${t.output}`, modalities('output')],
      ...(model.parameters?.architecture
        ? [[t.architecture, model.parameters.architecture] as [string, string]]
        : []),
      ...(model.languages?.length
        ? [[t.languages, model.languages.join(', ')] as [string, string]]
        : []),
    ]),
    Object.keys(model.capabilities).length
      ? section(t.capabilities, facts(fieldRows(model.capabilities, locale)))
      : '',
    ...Object.entries(model.specs ?? {}).map(([key, value]) =>
      section(
        `${t.specifications} · ${fieldName(key, locale)}`,
        facts(fieldRows(value, locale)),
      ),
    ),
    extraLimits.length
      ? section(
          t.limits,
          facts(fieldRows(Object.fromEntries(extraLimits), locale)),
        )
      : '',
    benchmarks?.length
      ? section(
          t.benchmarks,
          table(
            [[t.benchmarks], [t.score], [t.metric], [t.dataset], [t.released]],
            benchmarks,
            t.benchmarks,
          ),
        )
      : '',
    ...(
      [
        [t.weights, weights],
        [t.links, model.links],
        [t.sources, sources],
      ] as const
    ).map(([label, items]) => {
      const links = items && resourceLinks(items);
      return links
        ? section(label, `<ul class="resource-list">${links}</ul>`)
        : '';
    }),
    section(
      t.providers,
      model.providers.length
        ? `<ul class="linked-entities">${model.providers
            .map((id) => {
              const provider = providers.get(id);
              return `<li><a href="${escapeHtml(detailPath(locale, 'provider', id))}">${logo(provider?.icon, provider?.name ?? id)}<span>${escapeHtml(provider?.name ?? id)}</span></a></li>`;
            })
            .join('')}</ul>`
        : `<p>${missing}</p>`,
    ),
  ].join('');
}

type ListingCost = NonNullable<ResolvedProviderModelV2['cost']>;
type ModalityCost = NonNullable<ListingCost['text']>;
const tokenRate = (rate: { unit?: string } | undefined) =>
  rate && (!rate.unit || rate.unit === 'token');

function batchAndTiers(model: ResolvedProviderModelV2, locale: Locale) {
  const labels = new Set<string>(model.capabilities?.service_tier);
  if (model.capabilities?.batch) labels.add('Batch');
  function collect(condition: unknown) {
    if (!condition || typeof condition !== 'object') return;
    for (const [key, rule] of Object.entries(condition)) {
      if (key === 'batch' && rule.equals === true) labels.add('Batch');
      if (key === 'service_tier') {
        if (rule.equals) labels.add(rule.equals);
        for (const tier of rule.in ?? []) labels.add(tier);
      }
      if (key === 'all' || key === 'any') {
        for (const item of rule) collect(item);
      }
    }
  }
  for (const multiplier of model.cost?.multipliers ?? [])
    collect(multiplier.when);
  for (const kind of ['text', 'audio', 'image', 'video'] as const) {
    for (const direction of ['input', 'output'] as const) {
      for (const override of model.cost?.[kind]?.[direction]?.overrides ?? [])
        collect(override.when);
    }
  }
  for (const [name, mode] of Object.entries(model.experimental?.modes ?? {})) {
    if (mode.service_tier) labels.add(mode.service_tier);
    else labels.add(name);
  }
  return [...labels].map((label) =>
    label === 'Batch' ? messages[locale].batch : label,
  );
}

function priceCell(
  value: number | undefined,
  rate: ModalityCost['input'] | ModalityCost['output'],
  locale: Locale,
) {
  const unit = rate?.unit ?? 'token';
  const suffix =
    unit === 'token'
      ? ''
      : ` / ${unit === 'character' ? '1M ' : ''}${messages[locale][unit]}`;
  return cell(
    escapeHtml(value === undefined ? missing : formatCost(value) + suffix),
    tokenRate(rate) ? value : undefined,
    'numeric',
  );
}

export function renderProvider(provider: ResolvedProviderV2, locale: Locale) {
  const t = messages[locale];
  const listings = Object.values(provider.models).sort((a, b) =>
    a.id.localeCompare(b.id, locale, { numeric: true }),
  );
  const rows = listings.map((model) => {
    const protocol = Object.keys(model.api ?? {});
    const { input, output } =
      model.cost?.text ??
      model.cost?.image ??
      model.cost?.audio ??
      model.cost?.video ??
      {};
    const cache = model.cost?.text?.input?.cache;
    const cacheRead = cache?.read ?? cache?.explicit?.read;
    const tiers = batchAndTiers(model, locale);
    const webSearch = model.cost?.web_search?.price;
    const title = model.model
      ? link(
          model.name,
          detailPath(locale, 'model', model.model),
          'listing-name',
        )
      : escapeHtml(model.name);
    const id = `<code class="entity-id">${escapeHtml(model.id)}</code>`;
    return `<tr data-search="${escapeHtml([model.name, model.id, model.model, ...protocol].join(' '))}">
      <th scope="row" data-value="${escapeHtml(model.id)}">${title}${id}</th>
      ${cell(displayNumber(model.limit?.context, locale), model.limit?.context, 'numeric')}
      ${cell(displayNumber(model.limit?.output, locale), model.limit?.output, 'numeric')}
      ${priceCell(input?.price, input, locale)}${priceCell(output?.price, output, locale)}
      ${priceCell(cacheRead, model.cost?.text?.input, locale)}
      ${cell(chips(tiers), tiers.join(' ') || undefined)}
      ${cell(chips(protocol), protocol.join(' ') || undefined)}
      ${webSearch !== undefined ? cell(escapeHtml(`${formatCost(webSearch)} / 1,000 ${t.searches}`), webSearch, 'numeric') : cell(missing)}
    </tr>`;
  });
  const doc = publicLink(provider.doc);
  const website = publicLink(provider.website);
  return [
    `<div class="drawer-links">${doc ? link(t.docsLink, doc) : ''}${website ? link(t.website, website) : ''}${link(t.json, providerPath(provider.id))}</div>`,
    facts([
      [t.models, displayNumber(listings.length, locale)],
      ['API', provider.api ?? missing],
      [t.sdk, provider.npm === 'none' ? missing : (provider.npm ?? missing)],
    ]),
    `<div class="listing-toolbar"><label class="filter-search"><span class="sr-only">${escapeHtml(t.filterListings)}</span><input type="search" autocomplete="off" placeholder="${escapeHtml(t.filterListings)}"></label><span role="status" class="listing-count mono"></span></div>`,
    table(
      [
        [t.providerModelId, 'id'],
        [t.context, 'context', 'number'],
        [t.output, 'output', 'number'],
        [t.inputRate, 'input', 'number'],
        [t.outputRate, 'output-rate', 'number'],
        [t.cacheRate, 'cache', 'number'],
        [t.batchTier, 'batch'],
        [t.protocols, 'protocols'],
        [t.webSearch, 'search', 'number'],
      ],
      rows,
      t.models,
      true,
    ),
    `<p class="listing-note">${escapeHtml(t.priceNote)}</p>`,
  ].join('');
}

export function setupProviderListings(content: HTMLElement, locale: Locale) {
  const input = element<HTMLInputElement>(content, 'input[type=search]');
  const count = element(content, '.listing-count');
  const { rows } = setupTable(
    element<HTMLTableElement>(content, 'table'),
    locale,
  );
  const filter = setupFilter(
    rows,
    input,
    () => true,
    (matches) => {
      count.textContent = `${matches.toLocaleString(locale)} ${messages[locale].modelsLabel}`;
    },
  );
  input.addEventListener('input', filter);
  filter();
}

export function renderDeveloper(
  developer: SearchItem,
  locale: Locale,
  index: SearchItem[],
) {
  const t = messages[locale];
  const website = publicLink(developer.website);
  const models = index.filter(
    (item) => item.kind === 'model' && developerId(item.id) === developer.id,
  );
  return [
    description(developer.description),
    `<div class="drawer-links">${website ? link(t.website, website) : ''}${link(t.viewModels, `${localePath(locale)}?by=${encodeURIComponent(developer.id)}`)}</div>`,
    facts([
      [t.models, displayNumber(developer.counts?.models, locale)],
      [t.providers, displayNumber(developer.counts?.providers, locale)],
      [t.openWeights, displayNumber(developer.counts?.open, locale)],
      [t.latestRelease, developer.released ?? missing],
    ]),
    models.length
      ? section(
          t.models,
          `<ul class="linked-entities">${models
            .map(
              (model) =>
                `<li><a href="${escapeHtml(detailPath(locale, 'model', model.id))}">${logo(model.icon, model.name)}<span>${escapeHtml(model.name)} <code class="entity-id">${escapeHtml(model.id)}</code></span></a></li>`,
            )
            .join('')}</ul>`,
        )
      : '',
  ].join('');
}
