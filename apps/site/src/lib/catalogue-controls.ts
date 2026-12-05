import {
  type DetailKind,
  detailKinds,
  type Locale,
  messages,
  modelPath,
  providerPath,
} from './catalogue';
import {
  renderDeveloper,
  renderLogoVariants,
  renderModel,
  renderProvider,
  setupProviderListings,
} from './details';
import { element } from './element';
import { loadSearchIndex, logoTile, setupSearch } from './search-controls';
import { setupFilter, setupTable } from './table-controls';

const locale = document.documentElement.lang as Locale;
const t = messages[locale];
const dialogs = Array.from(document.querySelectorAll('dialog'));
const drawer = element<HTMLDialogElement>(document, '#detail-dialog');
const detailKind = element<HTMLElement>(document, '#detail-kind');
const detailTitle = element<HTMLElement>(document, '#detail-title');
const detailId = element<HTMLElement>(document, '#detail-id');
const detailLogo = element<HTMLElement>(document, '#detail-logo');
const detailLogos = element<HTMLElement>(document, '#detail-logos');
const detailCopy = element<HTMLButtonElement>(document, '#detail-copy');
const detailContent = element<HTMLElement>(document, '#detail-content');
let detailRequest: AbortController | undefined;

const localeLinks =
  document.querySelectorAll<HTMLAnchorElement>('[data-locale-path]');
function updateLocaleLinks() {
  for (const link of localeLinks) {
    link.href = `${link.dataset.localePath}${location.search}${location.hash}`;
  }
}

function replaceUrl(update: (query: URLSearchParams) => void) {
  const url = new URL(location.href);
  update(url.searchParams);
  if (url.href !== location.href) history.replaceState(history.state, '', url);
  updateLocaleLinks();
}

function show(dialog: HTMLDialogElement) {
  for (const other of dialogs) {
    if (other !== dialog && other.open && other !== drawer) other.close();
  }
  if (!dialog.open) dialog.showModal();
}

function openDetail(kind: DetailKind, id: string) {
  replaceUrl((query) => {
    for (const key of detailKinds) query.delete(key);
    query.set(kind, id);
  });
  void openDrawer(kind, id);
}

const palette = element<HTMLDialogElement>(document, '#search-dialog');
const prepareSearch = setupSearch(palette, locale, openDetail);

async function openDrawer(kind: DetailKind, id: string) {
  detailRequest?.abort();
  const request = new AbortController();
  detailRequest = request;
  detailKind.textContent = t[kind];
  detailTitle.textContent = id;
  detailId.textContent = id;
  detailCopy.dataset.copy = id;
  detailCopy.textContent = t.copy;
  detailLogo.hidden = true;
  detailLogo.replaceChildren();
  detailLogos.hidden = true;
  detailLogos.replaceChildren();
  const progress = document.createElement('p');
  progress.setAttribute('role', 'status');
  progress.textContent = t.loading;
  detailContent.replaceChildren(progress);
  show(drawer);
  const body = drawer.querySelector<HTMLElement>('.drawer-body');
  body?.scrollTo(0, 0);
  body?.focus({ preventScroll: true });

  function render(name: string, icon: string | undefined, html: string) {
    detailTitle.textContent = name;
    detailLogo.replaceChildren(logoTile(icon, name, 28));
    detailLogo.hidden = false;
    detailContent.innerHTML = html;
    if (icon && icon !== 'default') {
      void renderLogoVariants(icon, locale)
        .then((variants) => {
          if (request.signal.aborted || !variants) return;
          detailLogos.innerHTML = variants;
          detailLogos.hidden = false;
        })
        .catch(() => {
          // Reopening the drawer retries the independent logo index request.
        });
    }
  }

  try {
    if (
      !/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?$/.test(id) ||
      (kind === 'model') !== id.includes('/')
    ) {
      throw new Error('Invalid detail ID');
    }
    if (kind === 'developer') {
      const index = await loadSearchIndex();
      if (request.signal.aborted) return;
      const developer = index.find(
        (item) => item.kind === 'developer' && item.id === id,
      );
      if (!developer) throw new Error('Unknown developer');
      render(
        developer.name,
        developer.icon,
        renderDeveloper(developer, locale, index),
      );
    } else {
      const path = kind === 'model' ? modelPath(id) : providerPath(id);
      const response = await fetch(path, { signal: request.signal });
      if (!response.ok) throw new Error('Entry unavailable');
      if (kind === 'model') {
        const [model, index] = await Promise.all([
          response.json(),
          loadSearchIndex().catch(() => []),
        ]);
        if (request.signal.aborted) return;
        render(model.name, model.icon, renderModel(model, locale, index));
      } else {
        const provider = await response.json();
        if (request.signal.aborted) return;
        render(provider.name, provider.icon, renderProvider(provider, locale));
        setupProviderListings(detailContent, locale);
      }
    }
  } catch {
    if (request.signal.aborted) return;
    progress.textContent = t.loadFailed;
    const retry = document.createElement('button');
    retry.className = 'button';
    retry.textContent = t.retry;
    retry.addEventListener('click', () => void openDrawer(kind, id));
    detailContent.append(retry);
  }
}

function restoreDrawer() {
  const query = new URLSearchParams(location.search);
  for (const kind of detailKinds) {
    const id = query.get(kind);
    if (!id) continue;
    void openDrawer(kind, id);
    return;
  }
  if (drawer.open) drawer.close();
}

drawer.addEventListener('close', () => {
  if (drawer.open) return;
  detailRequest?.abort();
  replaceUrl((query) => {
    for (const key of detailKinds) query.delete(key);
  });
});

const main = element<HTMLElement>(document, '.page-scroll');
const form = element<HTMLFormElement>(main, '#filters');
const input = element<HTMLInputElement>(form, 'input[type=search]');
const table = element<HTMLTableElement>(main, 'table');
const fields = Array.from(
  form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select'),
);
const pills = Array.from(
  form.querySelectorAll<HTMLButtonElement>('button[data-type]'),
);
const type = form.querySelector<HTMLSelectElement>('select[name=type]');
const clearButton = form.querySelector<HTMLButtonElement>('button.clear');
const count = element<HTMLElement>(form, '#result-count');
const empty = element<HTMLElement>(main, '#empty-state');
const { rows, sort } = setupTable(table, locale, (key, direction) => {
  replaceUrl((query) => {
    query.set('sort', key);
    query.set('direction', direction);
  });
});

const fieldValue = (field: HTMLInputElement | HTMLSelectElement) =>
  field instanceof HTMLInputElement && field.type === 'checkbox'
    ? field.checked
      ? field.value
      : ''
    : field.value;
const filter = setupFilter(
  rows,
  input,
  (row) =>
    fields.every((field) => {
      const value = fieldValue(field);
      return (
        field === input ||
        !value ||
        Boolean(row.dataset[field.name]?.split(' ').includes(value))
      );
    }),
  (matches) => {
    count.textContent = matches.toLocaleString(locale);
    empty.hidden = matches > 0;
    const hasFilter = fields.some((field) => Boolean(fieldValue(field)));
    if (clearButton) clearButton.hidden = !hasFilter;
    for (const pill of pills)
      pill.setAttribute(
        'aria-pressed',
        String(pill.dataset.type === type?.value),
      );
  },
);

function saveFilters() {
  filter();
  replaceUrl((query) => {
    for (const field of fields) {
      const value = fieldValue(field);
      if (value) query.set(field.name, value);
      else query.delete(field.name);
    }
  });
}

function restoreFilters() {
  const query = new URLSearchParams(location.search);
  for (const field of fields) {
    const value = query.get(field.name) ?? '';
    if (field instanceof HTMLInputElement && field.type === 'checkbox') {
      field.checked = value === field.value;
    } else {
      field.value = value;
      if (field instanceof HTMLSelectElement && field.selectedIndex < 0)
        field.value = '';
    }
  }
  const key = query.get('sort');
  if (key) sort(key, query.get('direction') === 'desc');
  filter();
}

form.addEventListener('submit', (event) => event.preventDefault());
form.addEventListener('reset', (event) => {
  event.preventDefault();
  for (const field of fields) {
    if (field instanceof HTMLInputElement && field.type === 'checkbox')
      field.checked = false;
    else field.value = '';
  }
  saveFilters();
  input.focus();
});
form.addEventListener('change', saveFilters);
input.addEventListener('input', saveFilters);
for (const pill of pills) {
  pill.addEventListener('click', () => {
    if (type) type.value = pill.dataset.type ?? '';
    saveFilters();
  });
}

for (const shortcut of document.querySelectorAll('[data-shortcut]')) {
  if (/Mac|iPhone|iPad/i.test(navigator.userAgent)) shortcut.textContent = '⌘K';
}

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    show(palette);
    prepareSearch();
  }
});

for (const dialog of dialogs) {
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      dialog.close();
  });
}

const sdkTabs = Array.from(
  document.querySelectorAll<HTMLButtonElement>('.sdk-tabs [role=tab]'),
);
function selectTab(tab: HTMLButtonElement) {
  for (const option of sdkTabs) {
    const selected = option === tab;
    option.setAttribute('aria-selected', String(selected));
    option.tabIndex = selected ? 0 : -1;
    const panel = document.getElementById(
      option.getAttribute('aria-controls') ?? '',
    );
    if (panel) panel.hidden = !selected;
  }
}
for (const [index, tab] of sdkTabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const length = sdkTabs.length;
    const next = {
      ArrowRight: (index + 1) % length,
      ArrowLeft: (index + length - 1) % length,
      Home: 0,
      End: length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    sdkTabs[next].focus();
    selectTab(sdkTabs[next]);
  });
}

async function copy(button: HTMLButtonElement) {
  const value = button.dataset.copy ?? '';
  try {
    await navigator.clipboard.writeText(value);
    if (button.dataset.copy === value) button.textContent = t.copied;
  } catch {
    if (button.dataset.copy === value) button.textContent = t.copyFailed;
  }
  window.setTimeout(() => {
    if (button.dataset.copy === value)
      button.textContent = button.dataset.copyLabel ?? t.copy;
  }, 1600);
}

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  const target = event.target;
  const trigger = target.closest<HTMLButtonElement>('[data-open]');
  if (trigger) {
    const dialog = dialogs.find((item) => item.id === trigger.dataset.open);
    if (dialog) {
      show(dialog);
      if (dialog === palette) prepareSearch();
    }
    return;
  }
  if (target.closest('[data-close]')) {
    target.closest('dialog')?.close();
    return;
  }
  const copyButton = target.closest<HTMLButtonElement>('[data-copy]');
  if (copyButton) {
    void copy(copyButton);
    return;
  }
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const anchor = target.closest<HTMLAnchorElement>('a');
  const row = target.closest<HTMLTableRowElement>('tr[data-entry]');
  const detail =
    anchor ??
    (getSelection()?.isCollapsed
      ? row?.querySelector<HTMLAnchorElement>('a[data-detail]')
      : undefined);
  const kind = detail?.dataset.detail as DetailKind | undefined;
  const id = detail?.dataset.id;
  if (kind && id) {
    event.preventDefault();
    openDetail(kind, id);
  }
});

window.addEventListener('hashchange', updateLocaleLinks);
window.addEventListener('popstate', () => {
  updateLocaleLinks();
  restoreFilters();
  restoreDrawer();
});
updateLocaleLinks();
restoreFilters();
restoreDrawer();
