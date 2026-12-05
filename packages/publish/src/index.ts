import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exportV2JsonSchema } from '@lmspeed/models-core';
import { catalog, root } from './catalog';
import {
  type LogoVariant,
  lobeHubLogoVariants,
  logoPath,
  resolveLobeIcon,
  resolveLogo,
} from './logos';

export type { DeploymentMetadata } from './catalog';
export { catalog, deploymentMetadata } from './catalog';
export { logoPath, resolveLobeIcon, resolveLogo, sanitizeSvg } from './logos';

const { api, models, index, modelCards, providerShards } = catalog;
const icons = new Set(['default']);
function logoPaths(records: Record<string, { icon?: string }>) {
  return Object.fromEntries(
    Object.entries(records).map(([id, { icon = 'default' }]) => {
      icons.add(icon);
      return [id, logoPath(icon)];
    }),
  );
}
const developers = logoPaths(models.developers);
const modelLogos = logoPaths(models.models);
const providers = logoPaths(index.providers);
const resolvedIcons = new Map<string, ReturnType<typeof resolveLogo>>();
const variants: Record<
  string,
  Partial<Record<LogoVariant, string>>
> = Object.fromEntries(
  [...icons].sort().flatMap((base) => {
    const forms = lobeHubLogoVariants(base);
    if (!forms.some(([variant]) => variant === 'mono')) {
      resolvedIcons.set(base, resolveLogo(base, root));
      return base === 'default' ? [] : [[base, { mono: logoPath(base) }]];
    }
    for (const [variant, icon] of forms) {
      resolvedIcons.set(icon, resolveLobeIcon(icon, variant));
    }
    return [
      [
        base,
        Object.fromEntries(
          forms.map(([variant, icon]) => [variant, logoPath(icon)]),
        ),
      ],
    ];
  }),
);
export const logoIndex = {
  schemaVersion: api.schemaVersion,
  buildHash: api.buildHash,
  developers,
  models: modelLogos,
  providers,
  variants,
  icons: Object.fromEntries(
    [...resolvedIcons].map(([icon, { metadata }]) => [
      logoPath(icon),
      metadata,
    ]),
  ),
};

export const artifacts = {
  api,
  models,
  index,
  modelCards,
  providerShards,
  logos: Object.fromEntries(
    [...resolvedIcons].map(([icon, { svg }]) => [icon, svg]),
  ),
  schema: exportV2JsonSchema(),
  coverage: readFileSync(join(root, 'coverage/models-dev.json'), 'utf8'),
};
