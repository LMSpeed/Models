import { catalog } from '@lmspeed/models-publish';
import { siteUrl } from '../lib/catalogue';

export const GET = () =>
  new Response(
    `# LMSpeed Models

> An open catalog of ${catalog.api.counts.models} model specifications and ${catalog.api.counts.providers} API providers. Credit LMSpeed and retain original field sources when reusing the data.

## Catalog

- [English](${siteUrl}/index.md)
- [简体中文](${siteUrl}/zh/index.md)
- [Русский](${siteUrl}/ru/index.md)

## API v2

- [Provider index](${siteUrl}/v2/index.json): Provider IDs, model counts, and shard hashes.
- [OpenAI provider shard](${siteUrl}/v2/providers/openai.json): Resolved models, endpoints, capabilities, and prices for a single provider.
- [GPT-5 model card](${siteUrl}/v2/models/openai/gpt-5.json): Canonical model specifications and provider IDs.
- [Model catalog](${siteUrl}/v2/models.json): Developers, canonical models, and aliases.
- [Normalized catalog](${siteUrl}/v2/api.json): Complete model and provider catalog with shared overrides.
- [Logo index](${siteUrl}/logos.json): Shared icon URLs and source metadata.
- [JSON Schema](${siteUrl}/v2/schema.json): Schema for the normalized catalog.
- [Coverage](${siteUrl}/coverage/models-dev.json): Coverage of the pinned models.dev baseline.
- [Deployment metadata](${siteUrl}/deployment.json): Commit and catalog build hash.

## Optional

- [Full catalog directory](${siteUrl}/llms-full.txt)
- [Data license](${siteUrl}/licenses/models-dev.txt)
- [Logo license](${siteUrl}/licenses/logos.txt)
`,
    {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        link: `<${siteUrl}/>; rel="canonical"`,
      },
    },
  );
