import {
  type DetailKind,
  detailPath,
  entityMonogram,
  type Locale,
  messages,
  type SearchItem,
  squareLogoTone,
  squareLogoUrl,
} from './catalogue';
import { element } from './element';
import { searchTerms } from './table-controls';

let indexPromise: Promise<SearchItem[]> | undefined;
export function loadSearchIndex() {
  indexPromise ??= fetch('/search.json')
    .then((response) => {
      if (!response.ok) throw new Error('Search index unavailable');
      return response.json() as Promise<SearchItem[]>;
    })
    .catch((error) => {
      indexPromise = undefined;
      throw error;
    });
  return indexPromise;
}

const iconDataset = (value: string | undefined) =>
  new Set((value ?? '').split(' ').filter(Boolean));
export const colorIcons = iconDataset(document.body.dataset.colorIcons);
export const monoIcons = iconDataset(document.body.dataset.monoIcons);
export const plateIcons = iconDataset(document.body.dataset.plateIcons);
export const plateSlugs = iconDataset(document.body.dataset.plateSlugs);

export function logoTile(icon: string | undefined, name: string, size: number) {
  const logo = document.createElement('span');
  logo.className = 'logo';
  logo.setAttribute('aria-hidden', 'true');
  logo.style.setProperty('--logo-size', `${size}px`);
  const src = squareLogoUrl(icon, colorIcons);
  if (src) {
    logo.dataset.tone = squareLogoTone(icon, monoIcons, plateIcons);
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    img.width = size;
    img.height = size;
    logo.append(img);
  } else {
    logo.classList.add('logo-monogram');
    logo.textContent = entityMonogram(name);
  }
  return logo;
}

function highlight(element: HTMLElement, value: string, terms: string[]) {
  const escaped = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escaped.length) {
    element.textContent = value;
    return;
  }
  const pattern = new RegExp(escaped.join('|'), 'giu');
  let end = 0;
  for (const match of value.matchAll(pattern)) {
    element.append(value.slice(end, match.index));
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    element.append(mark);
    end = match.index + match[0].length;
  }
  element.append(value.slice(end));
}

function searchable({ name, id, terms }: SearchItem) {
  return [name, id, terms ?? ''].map((value) =>
    value.normalize('NFKC').toLowerCase(),
  );
}

function score(fields: string[], terms: string[]) {
  let total = 0;
  for (const term of terms) {
    const scores = fields.map((field, index) => {
      if (field === term) return 200 - index * 20;
      if (field.startsWith(term)) return 100 - index * 20;
      return field.includes(term) ? 40 - index * 10 : 0;
    });
    const best = Math.max(...scores);
    if (!best) return -1;
    total += best;
  }
  return total;
}

export function setupSearch(
  dialog: HTMLDialogElement,
  locale: Locale,
  openDetail: (kind: DetailKind, id: string) => void,
) {
  const t = messages[locale];
  const query = element<HTMLInputElement>(dialog, '#palette-query');
  const results = element<HTMLElement>(dialog, '#palette-results');
  const status = element<HTMLElement>(dialog, '#palette-status');
  const retry = element<HTMLButtonElement>(dialog, '#palette-retry');
  let index: { item: SearchItem; fields: string[] }[] | undefined;
  let options: HTMLAnchorElement[] = [];
  let active = 0;

  function select(position: number, scroll = false) {
    options[active]?.setAttribute('aria-selected', 'false');
    active = position;
    const option = options[active];
    if (!option) {
      query.removeAttribute('aria-activedescendant');
      return;
    }
    option.setAttribute('aria-selected', 'true');
    query.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    if (!index) return;
    const terms = searchTerms(query.value);
    const matches = terms.length
      ? index
          .map(({ item, fields }) => ({ item, rank: score(fields, terms) }))
          .filter(({ rank }) => rank >= 0)
          .sort((a, b) => b.rank - a.rank)
          .map(({ item }) => item)
      : index.map(({ item }) => item);
    const visible = matches.slice(0, 60);
    options = visible.map(({ kind, id, name, icon }, position) => {
      const option = document.createElement('a');
      option.href = detailPath(locale, kind, id);
      option.id = `palette-option-${position}`;
      option.className = 'palette-option';
      option.tabIndex = -1;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      const label = document.createElement('span');
      label.className = 'palette-label';
      const title = document.createElement('strong');
      const subtitle = document.createElement('code');
      highlight(title, name, terms);
      highlight(subtitle, id, terms);
      label.append(title, subtitle);
      const category = document.createElement('span');
      category.className = 'chip';
      category.textContent = t[kind];
      option.append(logoTile(icon, name, 20), label, category);
      option.addEventListener('click', (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        openDetail(kind, id);
      });
      return option;
    });
    results.replaceChildren(...options);
    status.textContent = matches.length
      ? `${matches.length > visible.length ? `${visible.length} / ` : ''}${matches.length.toLocaleString(locale)} ${t.results}`
      : t.noResults;
    select(0);
    dialog.querySelector('.palette-scroll')?.scrollTo(0, 0);
  }

  async function prepare() {
    if (index) {
      render();
      return;
    }
    retry.hidden = true;
    status.textContent = t.loading;
    try {
      index = (await loadSearchIndex()).map((item) => ({
        item,
        fields: searchable(item),
      }));
      if (dialog.open) render();
    } catch {
      status.textContent = t.searchFailed;
      retry.hidden = false;
    }
  }

  retry.addEventListener('click', prepare);
  query.addEventListener('input', render);
  query.addEventListener('keydown', (event) => {
    if (!options.length || event.isComposing) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        select(
          (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) %
            options.length,
          true,
        );
        break;
      case 'Enter':
        event.preventDefault();
        options[active]?.click();
        break;
    }
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) query.setAttribute('aria-expanded', 'false');
  });
  return () => {
    query.setAttribute('aria-expanded', 'true');
    query.focus();
    query.select();
    void prepare();
  };
}
