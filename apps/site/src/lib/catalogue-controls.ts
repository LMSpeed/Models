const modelsTab = document.querySelector<HTMLAnchorElement>('#models-tab');
const providersTab =
  document.querySelector<HTMLAnchorElement>('#providers-tab');
const modelsPanel = document.querySelector<HTMLElement>('#models');
const providersPanel = document.querySelector<HTMLElement>('#providers');

if (modelsTab && providersTab && modelsPanel && providersPanel) {
  const tabs = [modelsTab, providersTab];
  const panels = [modelsPanel, providersPanel];
  let active = location.hash === '#providers' ? 1 : 0;
  const selectTab = (index: number) => {
    active = index;
    for (const [position, tab] of tabs.entries()) {
      const selected = index === position;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[position].hidden = !selected;
    }
  };
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      selectTab(index);
      if (location.hash !== tab.hash) history.pushState(null, '', tab.hash);
    });
    tab.addEventListener('keydown', (event) => {
      const next = {
        ArrowLeft: 1 - index,
        ArrowRight: 1 - index,
        Home: 0,
        End: 1,
      }[event.key];
      if (next === undefined && event.key !== ' ') return;
      event.preventDefault();
      const target = tabs[next ?? index];
      target.focus();
      target.click();
    });
  }
  window.addEventListener('hashchange', () => {
    if (location.hash === '#providers') selectTab(1);
    else if (location.hash === '#models' || !location.hash) selectTab(0);
    else selectTab(active);
  });
  selectTab(active);
}

const search = document.querySelector<HTMLInputElement>('#search');
const body = document.querySelector<HTMLTableSectionElement>('#model-rows');
const form = document.querySelector<HTMLFormElement>('#filters');
if (search && body && form) {
  const rows = Array.from(body.rows);
  const fields = [search, ...form.querySelectorAll('select')];
  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-sort]'),
  );
  const params = new URLSearchParams(location.search);
  const requestedSort = params.get('sort');
  let sort =
    buttons.some((button) => button.dataset.sort === requestedSort) &&
    requestedSort
      ? requestedSort
      : 'released';
  let descending = params.get('direction') !== 'asc';
  const numericKeys = new Set(['context', 'parameters', 'providerCount']);

  for (const field of fields) {
    field.value = params.get(field.name) ?? '';
    if (field instanceof HTMLSelectElement && field.selectedIndex < 0)
      field.value = '';
  }

  const refresh = () => {
    const query = search.value.trim().toLowerCase();
    let count = 0;
    for (const row of rows) {
      const matches =
        (!query || row.dataset.search?.includes(query)) &&
        fields.every(
          (field) =>
            field === search ||
            !field.value ||
            row.dataset[field.name]?.split(' ').includes(field.value),
        );
      row.hidden = !matches;
      if (matches) count++;
    }
    const counter = document.querySelector('#result-count');
    if (counter) counter.textContent = String(count);
    const empty = document.querySelector<HTMLElement>('#empty-state');
    if (empty) empty.hidden = count !== 0;
    const url = new URL(location.href);
    for (const field of fields) {
      if (field.value) url.searchParams.set(field.name, field.value);
      else url.searchParams.delete(field.name);
    }
    if (sort === 'released' && descending) {
      url.searchParams.delete('sort');
      url.searchParams.delete('direction');
    } else {
      url.searchParams.set('sort', sort);
      url.searchParams.set('direction', descending ? 'desc' : 'asc');
    }
    history.replaceState(null, '', url);
  };

  const order = () => {
    const sorted = [...rows].sort((a, b) => {
      const left = a.dataset[sort] ?? '';
      const right = b.dataset[sort] ?? '';
      if (!left && right) return 1;
      if (left && !right) return -1;
      const result = numericKeys.has(sort)
        ? Number(left) - Number(right)
        : left.localeCompare(right, 'en', { numeric: true });
      return (
        (descending ? -result : result) ||
        (a.dataset.model ?? '').localeCompare(b.dataset.model ?? '')
      );
    });
    body.append(...sorted);
    for (const button of buttons) {
      const header = button.closest('th');
      const selected = button.dataset.sort === sort;
      if (selected)
        header?.setAttribute(
          'aria-sort',
          descending ? 'descending' : 'ascending',
        );
      else header?.removeAttribute('aria-sort');
      const icon = button.querySelector('.sort-icon');
      if (icon) icon.textContent = selected ? (descending ? '↓' : '↑') : '↕';
    }
  };

  for (const field of fields)
    field.addEventListener(field === search ? 'input' : 'change', refresh);
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('reset', (event) => {
    event.preventDefault();
    for (const field of fields) field.value = '';
    refresh();
    search.focus();
  });
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const next = button.dataset.sort ?? 'name';
      descending =
        sort === next
          ? !descending
          : numericKeys.has(next) || next === 'released';
      sort = next;
      order();
      refresh();
    });
  }
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (modelsPanel?.hidden) modelsTab?.click();
      search.focus();
    }
  });
  if (requestedSort !== null || !descending) order();
  refresh();
}

document
  .querySelector<HTMLSelectElement>('#language')
  ?.addEventListener('change', (event) => {
    if (!(event.currentTarget instanceof HTMLSelectElement)) return;
    const target = new URL(location.href);
    target.pathname = event.currentTarget.value;
    location.assign(target);
  });

document.querySelector('#theme')?.addEventListener('click', () => {
  const dark =
    document.documentElement.classList.contains('dark') ||
    (!document.documentElement.classList.contains('light') &&
      matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', !dark);
  document.documentElement.classList.toggle('light', dark);
});
