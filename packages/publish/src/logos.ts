import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  findCatalogRoot,
  hashText,
  loadLobeHubIconSlugs,
  loadUpstreamIconSlugs,
  lobeHubIconsDirectory,
} from '@lmspeed/models-core';
import { XMLValidator } from 'fast-xml-parser';

const { version } = JSON.parse(
  readFileSync(join(dirname(lobeHubIconsDirectory), 'package.json'), 'utf8'),
) as { version: string };

const lobeHubSlugs = loadLobeHubIconSlugs();
const maxSvgBytes = 100 * 1024;
const dangerousMarkup =
  /<\s*(?:[\w.-]+:)?(?:script|foreignObject|iframe|object|embed|image|animate|animateTransform|animateMotion|set|discard|a)\b|\bon[a-z]+\s*=|javascript:|data:/i;

export const defaultSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="16" fill="#0f766e"/><path d="M18 43V21h6l8 12 8-12h6v22h-6V31l-8 11-8-11v12z" fill="#fff"/></svg>';

export function sanitizeSvg(value: string): string {
  const attributesRemoved = value.replace(
    /\sxmlns(?::[\w.-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/g,
    '',
  );
  if (
    Buffer.byteLength(value) > maxSvgBytes ||
    !/^(?:\s|<\?xml\s[^?]*\?>)*<svg[\s/>]/.test(value) ||
    XMLValidator.validate(value) !== true ||
    dangerousMarkup.test(attributesRemoved) ||
    /<!DOCTYPE|<!ENTITY|<\?(?!xml\s)|&#|\\|(?:href|src)\s*=\s*["'](?!#)|url\((?!\s*["']?#)|@import|https?:/i.test(
      attributesRemoved,
    )
  )
    throw new Error('Unsafe SVG resource');
  return value.replace(/currentColor/gi, '#111827');
}

const svgNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const white = /^(?:#fff(?:fff)?|white|rgb\(\s*255(?:\s*,\s*255){2}\s*\))$/i;
const neutral = /^(?:none|transparent|inherit|currentcolor)$/i;
const presentationPaint =
  /(\s(?:fill|stroke|color|stop-color)\s*=\s*)(["'])(.*?)\2/gis;
const cssPaint =
  /((?:^|[;{])\s*(?:fill|stroke|color|stop-color)\s*:\s*)([^;}!]+)/gi;
const inlineOrStylesheet =
  /(\sstyle\s*=\s*)(["'])([\s\S]*?)\2|(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;

function transformPaint(svg: string, transform: (paint: string) => string) {
  return svg
    .replace(
      presentationPaint,
      (_, key, quote, paint) => `${key}${quote}${transform(paint)}${quote}`,
    )
    .replace(
      inlineOrStylesheet,
      (_, attr, quote, inline, open, sheet, close) => {
        const css = String(inline ?? sheet).replace(
          cssPaint,
          (_, key, paint) => `${key}${transform(paint)}`,
        );
        return attr ? `${attr}${quote}${css}${quote}` : `${open}${css}${close}`;
      },
    );
}

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, 's').exec(tag)?.[2];
}

function withViewBox(svg: string): string {
  const opening = /^<svg(?:\s[^>]*?)?\/?>/.exec(svg)?.[0];
  if (!opening) throw new Error('Missing SVG root');
  const viewBox = attribute(opening, 'viewBox');
  const dimensions =
    viewBox === undefined
      ? [
          '0',
          '0',
          ...['width', 'height'].map(
            (key) => attribute(opening, key)?.replace(/px$/i, '') ?? '',
          ),
        ]
      : viewBox.trim().split(/[\s,]+/);
  if (
    dimensions.length !== 4 ||
    !dimensions.every(
      (part) => svgNumber.test(part) && Number.isFinite(Number(part)),
    ) ||
    dimensions.slice(2).some((part) => Number(part) <= 0)
  )
    throw new Error('Invalid SVG viewBox');
  return viewBox === undefined
    ? svg.replace(/^<svg/, `<svg viewBox="${dimensions.join(' ')}"`)
    : svg;
}

export function normalizeUpstreamSvg(raw: string): string {
  if (dangerousMarkup.test(raw) || Buffer.byteLength(raw) > maxSvgBytes)
    throw new Error('Unsafe SVG resource');
  let svg = raw
    .replace(/<\?xml\s[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[^>[]*(?:\[[\s\S]*?\]\s*)?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(
      /<metadata\b[^>]*\/>|<metadata\b[^>]*>[\s\S]*?<\/metadata\s*>/gi,
      '',
    )
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+(?=\n)/g, '')
    .trim();
  // Paint in masks and filters affects compositing. Preserve it, along with
  // multicolor logos and logos that use an implicitly black background rect.
  let whiteOnly = !/<(?:mask|filter)\b/i.test(svg);
  transformPaint(svg, (paint) => {
    if (!white.test(paint.trim()) && !neutral.test(paint.trim()))
      whiteOnly = false;
    return paint;
  });
  for (const match of svg.matchAll(/<rect\b[^>]*>/gi)) {
    if (
      !/\s(?:fill|class|style)\s*=/.test(match[0]) &&
      !/\sfill\s*=/.test(/^<svg[^>]*>/.exec(svg)?.[0] ?? '')
    )
      whiteOnly = false;
  }
  if (whiteOnly) {
    svg = transformPaint(svg, (paint) =>
      white.test(paint.trim()) ? 'currentColor' : paint,
    );
  }
  return `${sanitizeSvg(withViewBox(svg))}\n`;
}

export const logoPath = (icon = 'default') => `/v2/logos/${icon}.svg`;

const variantSuffixes = {
  mono: '',
  color: '-color',
  text: '-text',
  'text-cn': '-text-cn',
  brand: '-brand',
  'brand-color': '-brand-color',
} as const;
export type LogoVariant = keyof typeof variantSuffixes;

export function lobeHubLogoVariants(base: string) {
  return (Object.entries(variantSuffixes) as [LogoVariant, string][])
    .map(([variant, suffix]) => [variant, `${base}${suffix}`] as const)
    .filter(([, icon]) => lobeHubSlugs.has(icon));
}

export function resolveLobeIcon(icon: string, variant: LogoVariant = 'mono') {
  if (icon === 'default') return resolveDefaultLogo();
  if (!lobeHubSlugs.has(icon)) throw new Error(`Unknown LobeHub icon: ${icon}`);
  return logoAsset(icon, variant, {
    svg: readFileSync(join(lobeHubIconsDirectory, `${icon}.svg`), 'utf8'),
    source: '@lobehub/icons-static-svg',
    version,
    repository: 'https://github.com/lobehub/lobe-icons',
  });
}

function logoAsset(
  icon: string,
  variant: LogoVariant,
  asset: {
    svg: string;
    source: string;
    version: string;
    repository: string;
  },
) {
  const { svg: raw, ...metadata } = asset;
  const svg = sanitizeSvg(raw);
  return {
    svg,
    metadata: {
      icon,
      variant,
      ...metadata,
      license: 'MIT',
      sha256: hashText(svg),
    },
  };
}

function resolveDefaultLogo() {
  return logoAsset('default', 'mono', {
    svg: defaultSvg,
    source: 'LMSpeed',
    version: '1',
    repository: 'https://github.com/LMSpeed/models',
  });
}

export function resolveLogo(icon: string, root = findCatalogRoot()) {
  if (lobeHubSlugs.has(icon)) return resolveLobeIcon(icon);
  if (root && loadUpstreamIconSlugs(root).has(icon)) {
    const svg = readFileSync(
      join(root, 'logos', 'upstream', `${icon}.svg`),
      'utf8',
    );
    return logoAsset(icon, 'mono', {
      svg,
      source: 'anomalyco/models.dev',
      version: `sha256:${hashText(svg)}`,
      repository: 'https://github.com/anomalyco/models.dev',
    });
  }
  return resolveDefaultLogo();
}
