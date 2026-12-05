import { catalog, logoIndex } from '@lmspeed/models-publish';
import { catalogueRows, developerId, type SearchItem } from './catalogue';

export const colorIcons = new Set(
  Object.entries(logoIndex.variants).flatMap(([icon, forms]) =>
    forms.color ? [icon] : [],
  ),
);
export const models = catalogueRows(catalog.modelCards);
export const providers = Object.values(catalog.index.providers);
export const aliasesByModel = new Map<string, string[]>();
for (const [alias, id] of Object.entries(catalog.models.aliases)) {
  const aliases = aliasesByModel.get(id) ?? [];
  aliases.push(alias);
  aliasesByModel.set(id, aliases);
}

type ModelPrice = { input?: number; output?: number };
export const modelPrices = new Map<string, ModelPrice>();
for (const provider of Object.values(catalog.providerShards)) {
  for (const model of Object.values(provider.models)) {
    if (!model.model || !model.cost?.text) continue;
    const price = modelPrices.get(model.model) ?? {};
    for (const direction of ['input', 'output'] as const) {
      const rate = model.cost.text[direction];
      if (!rate || (rate.unit && rate.unit !== 'token')) continue;
      price[direction] = Math.min(price[direction] ?? Infinity, rate.price);
    }
    modelPrices.set(model.model, price);
  }
}

const modelsByDeveloper = Map.groupBy(models, (model) => developerId(model.id));
export const developers = Object.entries(catalog.models.developers).map(
  ([id, developer]) => {
    const entries = modelsByDeveloper.get(id) ?? [];
    return {
      id,
      ...developer,
      released: entries.find((model) => model.release_date)?.release_date,
      counts: {
        models: entries.length,
        providers: new Set(entries.flatMap((model) => model.providers)).size,
        open: entries.filter((model) => model.open_weights === true).length,
      },
    };
  },
);

export function searchIndex(): SearchItem[] {
  return [
    ...models.map(({ id, name, icon, release_date }) => ({
      kind: 'model' as const,
      id,
      name,
      icon,
      released: release_date,
      terms: [
        catalog.models.developers[developerId(id)].name,
        ...(aliasesByModel.get(id) ?? []),
      ].join(' '),
    })),
    ...providers.map(({ id, name, icon }) => ({
      kind: 'provider' as const,
      id,
      name,
      icon,
    })),
    ...developers.map((developer) => ({
      kind: 'developer' as const,
      ...developer,
    })),
  ];
}
