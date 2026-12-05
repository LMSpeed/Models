import type {
  ResolvedModelV2,
  ResolvedProviderModelV2,
  ResolvedProviderV2,
} from '@lmspeed/models-core';
import en from '../messages/en.json';
import ru from '../messages/ru.json';
import zh from '../messages/zh.json';

export type Locale = 'en' | 'zh' | 'ru';
export const messages = { en, zh, ru };
export const locales: Locale[] = ['en', 'zh', 'ru'];
export const localePath = (locale: Locale) =>
  locale === 'en' ? '/' : `/${locale}/`;
export const siteUrl = 'https://models.lmspeed.net';
export const modelPath = (id: string) => `/v2/models/${id}.json`;
export const providerPath = (id: string) => `/v2/providers/${id}.json`;

export function catalogueRows(models: Record<string, ResolvedModelV2>) {
  return Object.values(models).sort(
    (a, b) =>
      (b.release_date ?? '').localeCompare(a.release_date ?? '') ||
      a.name.localeCompare(b.name, 'en'),
  );
}

export const displayNumber = (value: number | undefined, locale: Locale) =>
  value === undefined ? '—' : value.toLocaleString(locale);

export function modelModalities(model: ResolvedModelV2) {
  const modalities = [...model.modalities.input, ...model.modalities.output];
  return [
    ...new Set(modalities.flatMap((value) => [value, value.split('/')[0]])),
  ];
}

function pricePreview(model: ResolvedProviderModelV2) {
  for (const modality of ['text', 'image', 'audio', 'video'] as const) {
    const rates = model.cost?.[modality];
    if (rates?.input || rates?.output) {
      return {
        kind: 'modality' as const,
        id: model.id,
        name: model.name,
        modality,
        input: rates.input,
        output: rates.output,
      };
    }
  }
  if (model.cost?.web_search)
    return {
      kind: 'search' as const,
      id: model.id,
      name: model.name,
      search: model.cost.web_search.price,
    };
}

export function providerPrice(provider: ResolvedProviderV2) {
  for (const model of Object.values(provider.models)) {
    const preview = pricePreview(model);
    if (preview) return preview;
  }
}

export function providerEndpoints(provider: ResolvedProviderV2) {
  const endpoints = new Set<string>();
  if (provider.api) endpoints.add(provider.api);
  for (const model of Object.values(provider.models)) {
    for (const api of Object.values(model.api ?? {})) {
      if (api.base_url) endpoints.add(api.base_url);
    }
  }
  return [...endpoints];
}
