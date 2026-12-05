import { createHash } from 'node:crypto';
import { nextVersion } from './state';

export function versionForRelease(
  configured: string,
  releases: ReadonlyArray<{ tag_name: string }>,
  changes: Parameters<typeof nextVersion>[1],
): string {
  return releases.some((release) => release.tag_name === `sdk-v${configured}`)
    ? nextVersion(configured, changes)
    : configured;
}

export function preparedConfig<T extends { version: string }>(
  config: T,
  changes: unknown[],
): T & { changeSet: string } {
  return {
    ...config,
    changeSet: createHash('sha256')
      .update(JSON.stringify(changes))
      .digest('hex'),
  };
}
