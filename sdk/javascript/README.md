# @lmspeed/models

Read the LMSpeed v2 catalog in browsers, Node.js 22+, and edge runtimes. The package has zero runtime dependencies and includes ESM, CommonJS, and TypeScript declarations.

```ts
import { Catalog, Client } from '@lmspeed/models';

const client = new Client({ timeoutMs: 5000 });
const card = await client.fetchModel('openai/gpt-5.6-sol');
const provider = await client.fetchProvider('openai');
const index = await client.fetchIndex();
const models = await client.fetchModels();

const catalog = await client.refresh();
const model = catalog.getModel('gpt-5.6-sol', 'openai');
const listing = catalog.getProviderModel('openai', 'gpt-5.6-sol');
const logo = catalog.iconUrl(card.icon ?? 'default');
const offline = Catalog.fromJson(savedApiJson);
```

`resolveModelId` reports `resolved`, `ambiguous`, or `not_found`. Resolution checks canonical IDs and exact aliases before unqualified matches. With a namespace, the SDK checks that namespace. All names are case-sensitive. `filterModels` accepts model type, status, developer ID, and input and output modalities.

Each endpoint revalidates its own ETag and shares one request among concurrent callers. Pass an `AbortSignal` to cancel an individual call. `client.current` keeps the last successful full catalog. Treat cached results as read-only. Optional fields and future enum strings can appear as the v2 catalog evolves.
