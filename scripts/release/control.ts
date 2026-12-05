import { appendFile, readdir, readFile } from 'node:fs/promises';
import { api, run } from '../lib/process';
import {
  recoverableEcosystems,
  stateFromBody,
  UnsupportedReleaseSchema,
} from './state';

const repo = process.env.GITHUB_REPOSITORY ?? 'LMSpeed/models';
let mode = 'none';
let commit = run('git', ['rev-parse', 'HEAD']);
const changes = (await readdir('.changes')).filter((name) =>
  name.endsWith('.json'),
);
const releases = api<Array<{ draft: boolean; body: string; tag_name: string }>>(
  `repos/${repo}/releases?per_page=100`,
);
const config = JSON.parse(await readFile('release.json', 'utf8')) as {
  version: string;
};
const ref = process.env.GITHUB_REF;
const tagged = ref?.startsWith('refs/tags/');
if (tagged && ref !== `refs/tags/sdk-v${config.version}`)
  throw new Error('SDK tag and release configuration differ');

const pending = releases
  .filter((item) => item.draft && item.body.includes('lmspeed-release-state'))
  .flatMap((item) => {
    try {
      return [stateFromBody(item.body)];
    } catch (error) {
      if (error instanceof UnsupportedReleaseSchema) return [];
      throw error;
    }
  })
  .find(
    (state) =>
      (!tagged ||
        (state.version === config.version && state.commit === commit)) &&
      recoverableEcosystems(state, process.env.SDK_PUBLISH_ECOSYSTEMS).length >
        0,
  );
if (pending) {
  mode = 'publish';
  commit = pending.commit;
} else if (!tagged && changes.length) mode = 'prepare';
else if (!tagged) {
  if (
    !releases.some(
      (item) =>
        (item as { tag_name?: string }).tag_name === `sdk-v${config.version}`,
    )
  ) {
    mode = 'publish';
    commit = run('git', ['log', '-1', '--format=%H', '--', 'release.json']);
  }
}
if (process.env.GITHUB_OUTPUT)
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `mode=${mode}\ncommit=${commit}\n`,
  );
process.stdout.write(`${JSON.stringify({ mode, commit })}\n`);
