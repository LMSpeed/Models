import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export const SCHEMA_VERSION = 2;

const segmentPattern = /^[a-z0-9][a-z0-9._-]*$/;
const windowsDevice = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/;

export function isSafePathSegment(segment: string): boolean {
  return (
    segment.length <= 255 &&
    segmentPattern.exec(segment)?.[0] === segment &&
    !segment.endsWith('.') &&
    !windowsDevice.test(segment)
  );
}

const encodedPrefix = 'x--encoded-';

export function toSafeModelRelPath(providerModelId: string): string {
  if (!providerModelId) throw new Error('Provider model ID is empty');
  const segments = providerModelId.split('/');
  return segments
    .map((segment, index) => {
      if (
        isSafePathSegment(segment) &&
        segment.length <= 250 &&
        !segment.startsWith(encodedPrefix) &&
        !(index < segments.length - 1 && segment.endsWith('.toml'))
      )
        return segment;
      const hint = segment
        .toLowerCase()
        .replaceAll(':', '--')
        .replace(/[^a-z0-9._-]+/g, '-')
        .slice(0, 48)
        .replace(/\.+$/, '');
      const hash = createHash('sha256')
        .update(segment, 'utf16le')
        .digest('hex')
        .slice(0, 24);
      return `${encodedPrefix}${hint}-${hash}`;
    })
    .join('/');
}

const urlGrammar =
  /^([a-z][a-z0-9+.-]*):(?:(?:\/\/([^/?#]*))?([a-z0-9._~!$&'()*+,;=:@%/-]*))(?:\?([a-z0-9._~!$&'()*+,;=:@%/?-]*))?(?:#([a-z0-9._~!$&'()*+,;=:@%/?-]*))?$/i;
const authorityGrammar =
  /^(?:[a-z0-9._~!$&'()*+,;=:%-]*@)?(?:\[[0-9a-f:.]+\]|[a-z0-9._~!$&'()*+,;=%-]*)(?::[0-9]+)?$/i;
const networkScheme = /^(?:https?|wss?|ftp)$/i;

export function strictAsciiUrl(value: string): boolean {
  if (!/^[!-~]+$/.test(value) || value.trim() !== value) return false;
  const parts = urlGrammar.exec(value);
  if (!parts || parts[0] !== value || /%(?![0-9a-f]{2})/i.test(value))
    return false;
  const [, scheme, authority] = parts;
  if (authority !== undefined && !authorityGrammar.test(authority))
    return false;
  if (networkScheme.test(scheme) && !authority) return false;
  return URL.canParse(value);
}

export function normalizeAsciiUrl(value: string): string {
  const url = new URL(value).toString();
  if (!strictAsciiUrl(url)) throw new Error(`Invalid ASCII URL: ${value}`);
  return url;
}

export function isEndpointTemplate(value: string): boolean {
  const variable = /\$\{[A-Z_][A-Z0-9_]*\}/g;
  if (!/\$\{[A-Z_][A-Z0-9_]*\}/.test(value)) return false;
  return strictAsciiUrl(
    value
      .replace(/^\$\{[A-Z_][A-Z0-9_]*\}/, 'https://endpoint.example')
      .replace(variable, 'placeholder'),
  );
}

const require = createRequire(import.meta.url);
export const lobeHubIconsDirectory = join(
  dirname(require.resolve('@lobehub/icons-static-svg/package.json')),
  'icons',
);

export function loadLobeHubIconSlugs(): ReadonlySet<string> {
  return new Set(
    readdirSync(lobeHubIconsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.svg'))
      .map((entry) => entry.name.slice(0, -4))
      .sort(),
  );
}

export function findCatalogRoot(start = process.cwd()): string | undefined {
  let directory = start;
  while (!existsSync(join(directory, 'aliases.toml'))) {
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
  return directory;
}

export function isUpstreamIconSlug(slug: string): boolean {
  return slug !== 'default' && slug.length <= 251 && isSafePathSegment(slug);
}

export function loadUpstreamIconSlugs(
  root = findCatalogRoot(),
): ReadonlySet<string> {
  if (!root) return new Set();
  const directory = join(root, 'logos', 'upstream');
  if (
    !lstatSync(join(root, 'logos'), { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()
  )
    return new Set();
  return new Set(
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.svg'))
      .map((entry) => entry.name.slice(0, -4))
      .filter(isUpstreamIconSlug)
      .sort(),
  );
}

export function loadAvailableIconSlugs(root?: string): ReadonlySet<string> {
  return new Set([...loadLobeHubIconSlugs(), ...loadUpstreamIconSlugs(root)]);
}
