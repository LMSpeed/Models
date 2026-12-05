import type { ResolvedModelV2 } from '@lmspeed/models-core';
import en from '../messages/en.json';
import ru from '../messages/ru.json';
import zh from '../messages/zh.json';

export const messages = { en, zh, ru };
export type Locale = keyof typeof messages;
export const locales = ['en', 'zh', 'ru'] as const;
export const sections = ['models', 'providers', 'developers'] as const;
export type Section = (typeof sections)[number];
export const detailKinds = ['model', 'provider', 'developer'] as const;
export type DetailKind = (typeof detailKinds)[number];

export const localeLabels = { en: 'EN', zh: '中文', ru: 'RU' };
export const localePath = (locale: Locale, section: Section = 'models') =>
  `${locale === 'en' ? '' : `/${locale}`}${section === 'models' ? '' : `/${section}`}` ||
  '/';
export const markdownPath = (locale: Locale) =>
  locale === 'en' ? '/index.md' : `/${locale}/index.md`;
export const siteUrl = 'https://models.lmspeed.net';
export const modelPath = (id: string) => `/v2/models/${id}.json`;
export const providerPath = (id: string) => `/v2/providers/${id}.json`;
export const developerId = (id: string) => id.split('/')[0];
export type LogoTone = 'mono' | 'color' | 'plate';

export function squareLogoUrl(
  icon: string | undefined,
  colorIcons: ReadonlySet<string>,
) {
  if (!icon || icon === 'default') return;
  const slug = colorIcons.has(icon) ? `${icon}-color` : icon;
  return `/v2/logos/${encodeURIComponent(slug)}.svg`;
}

export function squareLogoTone(
  icon: string | undefined,
  monoIcons: ReadonlySet<string>,
  plateIcons: ReadonlySet<string>,
): LogoTone {
  if (!icon || icon === 'default') return 'mono';
  if (monoIcons.has(icon)) return 'mono';
  if (plateIcons.has(icon)) return 'plate';
  return 'color';
}

export function entityMonogram(name: string): string {
  const tokens =
    name
      .normalize('NFKC')
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const initials = tokens
    .slice(0, 2)
    .map((token) => [...token][0])
    .join('');
  const eastAsian =
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const letters =
    tokens.length === 1 && eastAsian.test(tokens[0])
      ? [...tokens[0]].slice(0, 2).join('')
      : initials;
  return [...letters.toUpperCase()].slice(0, 2).join('') || '?';
}
export const missing = '–';

export function detailPath(locale: Locale, kind: DetailKind, id: string) {
  const value = id.split('/').map(encodeURIComponent).join('/');
  return `${localePath(locale, `${kind}s`)}?${kind}=${value}`;
}

export function catalogueRows(models: Record<string, ResolvedModelV2>) {
  return Object.values(models).sort(
    (a, b) =>
      (b.release_date ?? '').localeCompare(a.release_date ?? '') ||
      a.name.localeCompare(b.name, 'en'),
  );
}

export const displayNumber = (value: number | undefined, locale: Locale) =>
  value === undefined ? missing : value.toLocaleString(locale);

export function modelModalities({ modalities }: ResolvedModelV2) {
  return [
    ...new Set(
      [...modalities.input, ...modalities.output].map((value) =>
        value === 'application/pdf' ? 'pdf' : value.split('/')[0],
      ),
    ),
  ];
}

export function parametersText(
  parameters: ResolvedModelV2['parameters'],
  locale: Locale,
) {
  const { total_billions: total, active_billions: active } = parameters ?? {};
  const totalText =
    total === undefined ? '' : `${displayNumber(total, locale)}B`;
  const activeText =
    active === undefined ? '' : `${displayNumber(active, locale)}B`;
  if (totalText && activeText) return `${totalText} (${activeText})`;
  return (
    totalText ||
    (activeText && `${activeText} (${messages[locale].active})`) ||
    missing
  );
}

const currency = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 12,
  useGrouping: true,
});
export const formatCost = (value?: number) =>
  value === undefined ? missing : `$${currency.format(value)}`;
export const booleanText = (value: boolean | undefined, locale: Locale) =>
  value === undefined ? missing : messages[locale][value ? 'yes' : 'no'];

export function publicLink(value?: string) {
  return value && /^https?:\/\//i.test(value) ? value : undefined;
}

export type SearchItem = {
  kind: DetailKind;
  id: string;
  name: string;
  icon?: string;
  terms?: string;
  description?: string;
  website?: string;
  counts?: { models: number; providers: number; open: number };
  released?: string;
};
