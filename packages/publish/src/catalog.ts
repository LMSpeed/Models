import { execFileSync } from 'node:child_process';
import {
  compileCatalogV2,
  findCatalogRoot,
  loadCatalogFromDisk,
  type NormalizedCatalogV2,
} from '@lmspeed/models-core';

const catalogRoot = findCatalogRoot();
if (!catalogRoot) throw new Error('TOML catalog root not found');
export const root = catalogRoot;
export const catalog = compileCatalogV2(loadCatalogFromDisk(root));

export interface DeploymentMetadata {
  schemaVersion: NormalizedCatalogV2['schemaVersion'];
  commit: string;
  buildHash: string;
  counts: NormalizedCatalogV2['counts'];
  builtAt: string;
}

export function deploymentMetadata(
  commit = process.env.MODELS_BUILD_COMMIT ??
    process.env.GITHUB_SHA ??
    execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
): DeploymentMetadata {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid build commit');
  const { schemaVersion, buildHash, counts } = catalog.api;
  return {
    schemaVersion,
    commit,
    buildHash,
    counts,
    builtAt: new Date().toISOString(),
  };
}
