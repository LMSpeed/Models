import { expect, test } from '@playwright/test';
import { verifyPublishedCatalog } from '../scripts/deployment';

test('user fetches the normalized catalog, aliases, and self-contained shards @site', async ({
  request,
  baseURL,
}) => {
  // Given the static catalog is published.
  // When the user fetches the aggregate files and OpenAI resources.
  for (const name of ['api', 'models', 'index']) {
    const versioned = await request.get(`/v2/${name}.json`);
    expect(versioned.ok()).toBe(true);
    expect(versioned.headers()['access-control-allow-origin']).toBe('*');
    const alias = await request.get(`/${name}.json`);
    expect(await alias.body()).toEqual(await versioned.body());
    expect(await versioned.json()).toMatchObject({
      schemaVersion: 2,
      buildHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  }
  const provider = await request.get('/v2/providers/openai.json');
  const model = await request.get('/v2/models/openai/gpt-5.json');
  // Then the model includes its hosts, and a host exposes inherited fields and pricing in one request.
  expect(await model.json()).toMatchObject({
    id: 'openai/gpt-5',
    type: 'chat',
    providers: expect.arrayContaining(['openai']),
  });
  expect(await provider.json()).toMatchObject({
    id: 'openai',
    models: {
      'gpt-5': {
        model: 'openai/gpt-5',
        type: 'chat',
        limit: { context: expect.any(Number) },
        cost: { text: { input: { price: expect.any(Number) } } },
      },
    },
  });
  const etag = provider.headers().etag;
  expect(etag).toMatch(/".+"/);
  const conditional = await request.get('/v2/providers/openai.json', {
    headers: { 'if-none-match': etag },
  });
  expect(conditional.status()).toBe(304);
  if (!baseURL) throw new Error('Missing Playwright base URL');
  const metadata = await (await request.get('/deployment.json')).json();
  await verifyPublishedCatalog(baseURL, metadata);
});

test('user discovers the schema, coverage, shared icons and localized markdown @site', async ({
  request,
}) => {
  // Given consumers can use discovery entry points from the public site.
  // When they follow references to the schema, icons, and machine-readable catalogue.
  const icons = await (await request.get('/logos.json')).json();
  const svg = await request.get(icons.providers.openai);
  const schema = await (await request.get('/v2/schema.json')).json();
  const coverage = await (
    await request.get('/coverage/models-dev.json')
  ).json();
  const deployment = await (await request.get('/deployment.json')).json();
  const index = await (await request.get('/v2/index.json')).json();
  // Then the published resources describe the same complete catalog and unknown resources return 404.
  expect(icons.providers.openai).toBe('/v2/logos/openai.svg');
  expect(icons.icons[icons.providers.openai]).toMatchObject({
    source: '@lobehub/icons-static-svg',
    license: 'MIT',
  });
  expect(svg.headers()['content-type']).toContain('image/svg+xml');
  expect(await svg.text()).toContain('<svg');
  expect(schema.properties.schemaVersion.const).toBe(2);
  expect(coverage).toMatchObject({
    supersetAchieved: true,
    missingFiles: [],
    missingFields: [],
  });
  expect(deployment).toMatchObject({
    commit: expect.stringMatching(/^[a-f0-9]{40}$/),
    counts: { providers: Object.keys(index.providers).length },
    buildHash: index.buildHash,
  });
  expect(await (await request.get('/zh/index.md')).text()).toContain(
    '/v2/models/openai/gpt-5.json',
  );
  expect(await (await request.get('/llms.txt')).text()).toContain(
    '/v2/api.json',
  );
  expect(await (await request.get('/llms-full.txt')).text()).toContain(
    '/ru/index.md',
  );
  expect(await (await request.get('/sitemap.xml')).text()).toContain(
    'hreflang="ru"',
  );
  for (const path of [
    '/v2/providers/unknown-provider.json',
    '/v2/models/openai/unknown-model.json',
    '/v2/logos/unknown-icon.svg',
  ]) {
    expect((await request.get(path)).status()).toBe(404);
  }
});

test('user compares and filters the desktop model directory @site', async ({
  page,
  request,
}) => {
  // Given the English catalog is open in a desktop browser.
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const { counts } = await (await request.get('/deployment.json')).json();
  await page.goto('/');
  const table = page.getByRole('table', { name: 'Models', exact: true });
  await expect(table.getByRole('row')).toHaveCount(counts.models + 1);
  await capture(page, 'desktop-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await capture(page, 'desktop-dark');
  // When the reader sorts by context and applies a keyword and type filter.
  const context = table.getByRole('columnheader', { name: 'Context' });
  await context.getByRole('button').click();
  await expect(context).toHaveAttribute('aria-sort', 'descending');
  const first = table.getByRole('row').nth(1);
  const highest = await first.getByRole('cell').nth(3).textContent();
  await context.getByRole('button').click();
  await expect(context).toHaveAttribute('aria-sort', 'ascending');
  const lowest = await first.getByRole('cell').nth(3).textContent();
  expect(Number((highest ?? '').replaceAll(',', ''))).toBeGreaterThan(
    Number((lowest ?? '').replaceAll(',', '')),
  );
  await page
    .getByRole('searchbox', { name: 'Filter models' })
    .fill('openai/gpt-5');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  // Then GPT-5 remains visible, clearing restores all rows, and the page fits without errors.
  await expect(
    table.getByRole('link', { name: 'GPT-5', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(table.getByRole('row')).toHaveCount(counts.models + 1);
  await expectViewport(page, 1440);
  expect(
    await page
      .getByRole('region', { name: 'Models' })
      .evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBe(0);
  expect(errors).toEqual([]);
});

test('user finds a model with the command palette and opens its shard @site', async ({
  page,
}) => {
  // Given the directory opens without requesting the GPT-5 card.
  const requests: string[] = [];
  page.on('request', (request) =>
    requests.push(new URL(request.url()).pathname),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  expect(requests).not.toContain('/v2/models/openai/gpt-5.json');
  // When the reader opens Search, enters the canonical ID and navigates with the keyboard.
  await page.keyboard.press('Meta+k');
  const palette = page.getByRole('dialog', { name: 'Search' });
  const query = palette.getByRole('combobox');
  await expect(query).toBeFocused();
  await query.fill('openai/gpt-5');
  await expect(palette.getByRole('option').first()).toContainText(
    'openai/gpt-5',
  );
  await expect(palette.locator('mark').first()).toBeVisible();
  await capture(page, 'search');
  await query.press('ArrowDown');
  await query.press('ArrowUp');
  const shard = page.waitForResponse((response) =>
    response.url().endsWith('/v2/models/openai/gpt-5.json'),
  );
  await query.press('Enter');
  expect((await shard).ok()).toBe(true);
  // Then the detail opens at a shareable URL and Escape returns to the directory.
  const detail = page.getByRole('dialog', { name: 'GPT-5', exact: true });
  await expect(detail.getByText('400,000', { exact: true })).toBeVisible();
  await expect(
    detail
      .getByRole('heading', { name: 'Providers' })
      .locator('..')
      .getByRole('link', { name: 'OpenAI', exact: true }),
  ).toHaveAttribute('href', '/providers?provider=openai');
  expect(new URL(page.url()).searchParams.get('model')).toBe('openai/gpt-5');
  await capture(page, 'model-detail');
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  expect(new URL(page.url()).searchParams.has('model')).toBe(false);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(palette).toBeVisible();
});

test('user opens provider rates and browses developers @site', async ({
  page,
  request,
}) => {
  // Given the reader starts on Models.
  await page.goto('/');
  const { counts } = await (await request.get('/deployment.json')).json();
  // When the reader visits Providers and opens OpenAI.
  const nav = page.getByRole('navigation', { name: 'Directories' });
  await nav.getByRole('link', { name: 'Providers' }).click();
  await expect(page).toHaveURL(/\/providers$/);
  const providers = page.getByRole('table', { name: 'Providers', exact: true });
  await expect(providers.getByRole('row')).toHaveCount(counts.providers + 1);
  const shard = page.waitForResponse((response) =>
    response.url().endsWith('/v2/providers/openai.json'),
  );
  await providers.getByRole('link', { name: 'OpenAI', exact: true }).click();
  expect((await shard).ok()).toBe(true);
  // Then the shard provides searchable pricing and Developers is a separate directory.
  const detail = page.getByRole('dialog', { name: 'OpenAI', exact: true });
  await detail.getByRole('searchbox').fill('gpt-5');
  const rates = detail
    .getByRole('table')
    .getByRole('row')
    .filter({
      has: page.getByText('gpt-5', { exact: true }),
    });
  await expect(rates).toContainText('$1.25');
  await expect(rates).toContainText('$10.00');
  await expect(rates).toContainText('$0.125');
  const output = detail.getByRole('columnheader', {
    name: 'Output $/1M',
    exact: true,
  });
  await output.getByRole('button').click();
  await expect(output).toHaveAttribute('aria-sort', 'descending');
  await page.keyboard.press('Escape');
  await nav.getByRole('link', { name: 'Developers' }).click();
  await expect(page).toHaveURL(/\/developers$/);
  const developers = page.getByRole('table', {
    name: 'Developers',
    exact: true,
  });
  await expect(developers.getByRole('row')).toHaveCount(counts.developers + 1);
  await developers.getByRole('link', { name: 'OpenAI', exact: true }).click();
  await expect(
    page
      .getByRole('dialog', { name: 'OpenAI' })
      .getByRole('link', { name: 'View models' }),
  ).toHaveAttribute('href', '/?by=openai');
});

test('user follows API and SDK quick starts @site', async ({
  page,
  context,
}) => {
  // Given the directory is open and the browser permits clipboard access.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  // When the reader opens How to use and selects the SDK tabs.
  await page.getByRole('button', { name: 'How to use' }).click();
  const help = page.getByRole('dialog', { name: 'How to use' });
  const panel = help.getByRole('tabpanel');
  await expect(panel).toContainText('/v2/api.json');
  await panel.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(
    panel.getByRole('button', { name: 'Copied', exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    '/v2/models/openai/gpt-5.json',
  );
  // Then each tab shows the pinned install command, an on-demand example, and a way to copy it.
  for (const [tab, version, example] of [
    ['JavaScript', '@lmspeed/models@0.2.0', 'fetchModel'],
    ['Python', 'lmspeed-models==0.2.0', 'fetch_model'],
    ['Rust', 'lmspeed-models@0.2.0', 'fetch_model'],
    ['Go', 'github.com/lmspeed/models/sdk/go@v0.2.0', 'FetchModel'],
  ]) {
    await help.getByRole('tab', { name: tab, exact: true }).click();
    await expect(help.getByRole('tabpanel')).toContainText(version);
    await expect(help.getByRole('tabpanel')).toContainText(example);
    await expect(
      help
        .getByRole('tabpanel')
        .getByRole('button', { name: 'Copy', exact: true }),
    ).toHaveCount(2);
  }
});

test('user switches languages on a shared detail URL from a narrow screen @site', async ({
  page,
  context,
}) => {
  // Given the English model directory opens a shared GPT-5 detail link at 390 px.
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const query = '?model=openai/gpt-5&utm_source=share#models';
  await page.goto('/');
  await capture(page, 'mobile');
  await page.goto(`/${query}`);
  // When the reader switches the language from the detail to Chinese and then Russian.
  for (const [language, path] of [
    ['中文', '/zh'],
    ['RU', '/ru'],
  ]) {
    const dialog = page.getByRole('dialog', { name: 'GPT-5', exact: true });
    await dialog.getByRole('link', { name: language, exact: true }).click();
    await expect(page).toHaveURL(
      (url) => url.pathname === path && url.search + url.hash === query,
    );
    await expect(dialog).toBeVisible();
    await expectViewport(page, 390);
  }
  // Then both switches preserve the detail and URL state without saving a locale preference.
  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: 'Меню', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Меню' })
    .getByRole('link', { name: 'Провайдеры' })
    .click();
  await expect(page).toHaveURL(/\/ru\/providers$/);
  await expectViewport(page, 360);
  expect(errors).toEqual([]);
});

async function expectViewport(
  page: import('@playwright/test').Page,
  width: number,
) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    width,
  );
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
}

async function capture(page: import('@playwright/test').Page, name: string) {
  if (process.env.MODELS_SITE_SCREENSHOTS === '1') {
    await page.screenshot({
      path: `.tmp-verify/${name}.png`,
      animations: 'disabled',
    });
  }
}

test('user searches other directories and follows an on-demand provider link @site', async ({
  page,
}) => {
  // Given the global palette is available from the Developers directory.
  await page.goto('/developers');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Search' });
  const query = palette.getByRole('combobox');
  // When the reader searches for OpenAI across the catalog.
  await query.fill('openai');
  const options = palette.getByRole('option');
  await expect(options.filter({ hasText: 'Developer' }).first()).toBeVisible();
  const provider = options.filter({ hasText: 'Provider' }).first();
  await expect(provider).toContainText('OpenAI');
  await provider.click();
  // Then the provider drawer opens and the same provider can be reached through a localized directory link.
  await expect(page.getByRole('dialog', { name: 'OpenAI' })).toBeVisible();
  await page.goto('/zh/providers?provider=openai&ref=compare#providers');
  const drawer = page.getByRole('dialog', { name: 'OpenAI' });
  await expect(drawer.getByRole('table')).toBeVisible();
  await drawer.getByRole('link', { name: 'RU' }).click();
  await expect(page).toHaveURL(
    /\/ru\/providers\?provider=openai&ref=compare#providers$/,
  );
  await expect(drawer.getByRole('table')).toBeVisible();
});
