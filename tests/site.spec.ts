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

test('user filters models and opens the provider directory @site', async ({
  page,
  request,
}) => {
  // Given the English catalog is open.
  await page.goto('/');
  const { counts } = await (await request.get('/deployment.json')).json();
  // When the user combines keyword, developer, type and modality filters.
  await page.getByRole('searchbox').fill('openai/gpt-5');
  await page
    .getByRole('combobox', { name: 'Developer', exact: true })
    .selectOption('openai');
  await page
    .getByRole('combobox', { name: 'Type', exact: true })
    .selectOption('chat');
  await page
    .getByRole('combobox', { name: 'Modality', exact: true })
    .selectOption('text');
  // Then the matched model links to its card and the Providers tab lists the public API and price preview.
  const model = page
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: 'GPT-5', exact: true }) });
  await expect(model).toBeVisible();
  await expect(model.locator('img')).toHaveAttribute(
    'src',
    '/v2/logos/openai.svg',
  );
  await expect(
    model.getByRole('link', { name: 'GPT-5', exact: true }),
  ).toHaveAttribute('href', '/v2/models/openai/gpt-5.json');
  await page.getByRole('searchbox').fill('missing-catalog-entry');
  await expect(page.getByRole('status')).toContainText(`0 / ${counts.models}`);
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await expect(model).toBeVisible();
  await page.getByRole('tab', { name: 'Models' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(
    page.getByRole('tab', { name: 'Providers', selected: true }),
  ).toBeFocused();
  await expect(
    page.getByRole('tabpanel', { name: 'Providers' }).getByRole('row'),
  ).toHaveCount(counts.providers + 1);
  const provider = page
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: 'OpenAI', exact: true }) });
  const openai = await (await request.get('/v2/providers/openai.json')).json();
  await expect(provider).toContainText(openai.api);
  await expect(provider).toContainText('$');
  await page.getByText('JavaScript / TypeScript', { exact: true }).click();
  await expect(
    page.getByText(/const model = await client.fetchModel/),
  ).toBeVisible();
});

test('user switches language with filters and anchor on a narrow screen @site', async ({
  page,
}) => {
  // Given a Chinese page with an explicit filter at mobile width.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/zh/?type=image#models');
  // When the reader chooses English.
  await page
    .getByRole('combobox', { name: '语言', exact: true })
    .selectOption('/');
  // Then the English route preserves the filter and anchor and fits the viewport.
  await page.waitForURL(
    (url) =>
      url.pathname === '/' &&
      url.searchParams.get('type') === 'image' &&
      url.hash === '#models',
  );
  await expect(
    page.getByRole('combobox', { name: 'Type', exact: true }),
  ).toHaveValue('image');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
});
