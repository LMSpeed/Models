import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  hashText,
  iconSchema,
  lobeHubIconsDirectory,
} from '@lmspeed/models-core';
import { XMLValidator } from 'fast-xml-parser';

const { version } = JSON.parse(
  readFileSync(join(dirname(lobeHubIconsDirectory), 'package.json'), 'utf8'),
) as { version: string };

export const defaultSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="16" fill="#0f766e"/><path d="M18 43V21h6l8 12 8-12h6v22h-6V31l-8 11-8-11v12z" fill="#fff"/></svg>';
export function sanitizeSvg(value: string): string {
  const attributesRemoved = value.replace(
    /xmlns(?:[:\w]*)?=["'][^"']*["']/g,
    '',
  );
  if (
    XMLValidator.validate(value) !== true ||
    !/<svg[\s>]/i.test(value) ||
    /<!DOCTYPE|<!ENTITY|<\s*(script|foreignObject|iframe|object|embed|image|a)\b|\bon[a-z]+\s*=|(?:href|src)\s*=\s*["'](?!#)|url\(\s*["']?(?!#)|@import|javascript:|data:|https?:/i.test(
      attributesRemoved,
    )
  )
    throw new Error('Unsafe SVG resource');
  return value.replace(/currentColor/g, '#111827');
}

export const logoPath = (icon = 'default') => `/v2/logos/${icon}.svg`;

export function resolveLobeIcon(icon: string) {
  const fallback = icon === 'default';
  const svg = sanitizeSvg(
    fallback
      ? defaultSvg
      : readFileSync(
          join(lobeHubIconsDirectory, `${iconSchema.parse(icon)}.svg`),
          'utf8',
        ),
  );
  return {
    svg,
    metadata: {
      icon,
      source: fallback ? 'LMSpeed' : '@lobehub/icons-static-svg',
      version: fallback ? '1' : version,
      license: 'MIT',
      repository: fallback
        ? 'https://github.com/LMSpeed/models'
        : 'https://github.com/lobehub/lobe-icons',
      sha256: hashText(svg),
    },
  };
}
