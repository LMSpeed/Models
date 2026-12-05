import { writeFile } from 'node:fs/promises';
import { exportV2JsonSchema } from '../packages/core/src/index';

// The strict publishing schema is a fixture. SDK types describe the open
// consumer contract and live with their respective packages.
await writeFile(
  new URL('../fixtures/contracts/schema.json', import.meta.url),
  `${JSON.stringify(exportV2JsonSchema(), null, 2)}\n`,
);
