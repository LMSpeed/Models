import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compileCatalogV2,
  loadCatalogFromDisk,
} from '../packages/core/src/index';
import { readUpstreamState } from './catalog-coverage';
import { validateCoverage } from './coverage-contract';

describe('user verifies the published v2 coverage inventory', () => {
  it('user rejects unrelated baselines and overstated provider coverage', () => {
    // Given the checked-in TOML catalog and its import report.
    const root = process.cwd();
    const { api } = compileCatalogV2(loadCatalogFromDisk(root));
    const { modelsDevCommit } = readUpstreamState(root);
    const report = JSON.parse(readFileSync('coverage/models-dev.json', 'utf8'));
    // When the report identifies another baseline or overstates the number of covered providers.
    const mismatch = { ...report, baselineCommit: 'a'.repeat(40) };
    const exaggerated = {
      ...report,
      counts: {
        ...report.counts,
        providers: {
          upstream: api.counts.providers + 1,
          covered: api.counts.providers + 1,
        },
      },
    };
    // Then both reports fail and the checked-in report identifies a complete superset.
    expect(() => validateCoverage(mismatch, api, modelsDevCommit)).toThrow(
      /baseline/,
    );
    expect(() => validateCoverage(exaggerated, api, modelsDevCommit)).toThrow(
      /exceeds/,
    );
    expect(
      validateCoverage(report, api, modelsDevCommit).supersetAchieved,
    ).toBe(true);
    expect(() =>
      validateCoverage({ ...report, supersetAchieved: false }, api),
    ).toThrow(/superset/);
  }, 20_000);
});
