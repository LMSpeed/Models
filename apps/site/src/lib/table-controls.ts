const normalized = (value: string) => value.normalize('NFKC').toLowerCase();
export const searchTerms = (value: string) =>
  normalized(value).trim().split(/\s+/).filter(Boolean);

export function setupTable(
  table: HTMLTableElement,
  locale: string,
  onSort?: (key: string, direction: string) => void,
) {
  const body = table.tBodies[0];
  const rows = Array.from(body.rows);
  const buttons = Array.from(
    table.querySelectorAll<HTMLButtonElement>('thead button[data-sort]'),
  );
  const collator = new Intl.Collator(locale, {
    numeric: true,
    sensitivity: 'base',
  });
  let active = buttons.find((button) =>
    button.closest('th')?.hasAttribute('aria-sort'),
  );
  let descending =
    active?.closest('th')?.getAttribute('aria-sort') === 'descending';

  function sort(key: string, reverse: boolean) {
    const button = buttons.find((item) => item.dataset.sort === key);
    const header = button?.closest('th');
    if (!button || !header) return;
    const column = header.cellIndex;
    const number = button.dataset.order === 'number';
    const sorted = [...rows].sort((a, b) => {
      const left = a.cells[column].dataset.value;
      const right = b.cells[column].dataset.value;
      if (left === undefined) return right === undefined ? 0 : 1;
      if (right === undefined) return -1;
      const order = number
        ? Number(left) - Number(right)
        : collator.compare(left, right);
      return reverse ? -order : order;
    });
    const fragment = document.createDocumentFragment();
    for (const row of sorted) fragment.append(row);
    body.append(fragment);
    active = button;
    descending = reverse;
    for (const item of buttons) {
      item.closest('th')?.removeAttribute('aria-sort');
      const icon = item.querySelector('.sort-icon');
      if (icon)
        icon.textContent = item === button ? (reverse ? '↓' : '↑') : '↕';
    }
    header.setAttribute('aria-sort', reverse ? 'descending' : 'ascending');
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      const key = button.dataset.sort ?? '';
      const reverse =
        button === active ? !descending : Boolean(button.dataset.order);
      sort(key, reverse);
      onSort?.(key, reverse ? 'desc' : 'asc');
    });
  }
  return { sort, rows };
}

export function setupFilter(
  rows: HTMLTableRowElement[],
  input: HTMLInputElement,
  extra: (row: HTMLTableRowElement) => boolean,
  update: (count: number) => void,
) {
  const haystacks = rows.map((row) => normalized(row.dataset.search ?? ''));
  function filter() {
    const terms = searchTerms(input.value);
    let count = 0;
    for (const [index, row] of rows.entries()) {
      const matches =
        extra(row) && terms.every((term) => haystacks[index].includes(term));
      row.hidden = !matches;
      if (matches) count++;
    }
    update(count);
  }
  return filter;
}
