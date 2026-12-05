import { deploymentMetadata } from '../packages/publish/src/index';
import {
  assertDeployment,
  mainCommit,
  verifyPublishedCatalog,
} from './deployment';
import { run } from './lib/process';

const commit = process.env.GITHUB_SHA ?? run('git', ['rev-parse', 'HEAD']);
const { builtAt: _builtAt, ...expected } = deploymentMetadata(commit);
const base = 'https://models.lmspeed.net';
const deadline = Date.now() + 15 * 60 * 1000;
let lastError = 'Worker has not served this commit';
while (Date.now() < deadline) {
  if ((await mainCommit()) !== commit) {
    console.log(`Deployment ${commit} superseded by a newer main commit`);
    process.exit(0);
  }
  try {
    const response = await fetch(`${base}/deployment.json`, {
      cache: 'no-cache',
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw new Error(`Deployment metadata HTTP ${response.status}`);
    assertDeployment(await response.json(), expected, commit);
    await verifyPublishedCatalog(base, expected);
    console.log(
      JSON.stringify({
        status: 'verified',
        ...expected,
        delivery: 'cloudflare-github-builds-alchemy',
      }),
    );
    process.exit(0);
  } catch (error) {
    lastError = String(error);
  }
  await new Promise((resolve) => setTimeout(resolve, 10000));
}
throw new Error(
  `Cloudflare GitHub build did not deploy ${commit}: ${lastError}`,
);
