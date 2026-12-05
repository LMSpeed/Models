import { z } from 'zod';
import {
  isEndpointTemplate,
  isSafePathSegment,
  loadAvailableIconSlugs,
  SCHEMA_VERSION,
  strictAsciiUrl,
} from './validation';

const text = z.string().min(1);
const flag = z.boolean().optional();
const positive = z.int().positive();
const amount = z.number().nonnegative();
const strings = z.array(text);
const date = z.union([
  z.iso.date(),
  z.string().regex(/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/),
]);
const url = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9+.-]*:[!-~]+$/)
  .refine(strictAsciiUrl, 'Expected an RFC 3986 ASCII URL')
  .meta({ format: 'uri' });
const endpoint = z.union([
  url,
  z
    .string()
    .regex(/^[!-~]*\$\{[A-Z_][A-Z0-9_]*\}[!-~]*$/)
    .refine(
      isEndpointTemplate,
      'Expected an ASCII endpoint template with environment variables',
    ),
]);
export const safeSegmentSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*$/)
  .refine(isSafePathSegment, 'Expected a Windows-safe path segment');
export const canonicalModelIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/)
  .refine(
    (value) => value.split('/').every(isSafePathSegment),
    'Expected a safe developer/model reference',
  );
export const createIconSchema = (slugs = loadAvailableIconSlugs()) =>
  z.enum([...slugs]);
export const iconSchema = createIconSchema();
export const modelTypeSchema = z.enum([
  'chat',
  'image',
  'video',
  'embedding',
  'reranking',
  'decision',
  'transcription',
  'speech',
  'realtime',
  'extraction',
  'audio',
]);
export type ModelTypeV2 = z.infer<typeof modelTypeSchema>;
const mime = z
  .string()
  .regex(/^(?:text|image|audio|video|application)\/[a-zA-Z0-9!#$&^_.+-]+$/);
const media = z.enum(['text', 'image', 'audio', 'video']);
export const modalitiesSchema = z.strictObject({
  input: z.array(z.union([media, mime])),
  output: z.array(
    z.union([media, mime, z.enum(['decision', 'embedding', 'reranking'])]),
  ),
});

const toolDetails = z.strictObject({
  strict: flag,
  choice: z.array(z.enum(['auto', 'none', 'required', 'tool'])).optional(),
  search: flag,
  freeform: z.array(z.enum(['text', 'lark', 'regex'])).optional(),
  updates: z.array(z.enum(['add', 'remove', 'replace'])).optional(),
});
const unsupported = z.strictObject({ supported: z.literal(false) });
const effort = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'default',
]);
const duration = z.string().regex(/^\d+(?:ms|s|m|h|d)$/);
const serviceTier = z.enum([
  'flex',
  'priority',
  'fast',
  'ultrafast',
  'standby',
]);
const cacheDetails = z.strictObject({
  ttl: z.array(duration).optional(),
  min_tokens: z.int().nonnegative().optional(),
});

export const capabilitiesSchema = z.strictObject({
  tools: z
    .discriminatedUnion('supported', [
      unsupported,
      toolDetails.extend({ supported: z.literal(true) }),
    ])
    .optional(),
  reasoning: z
    .discriminatedUnion('supported', [
      unsupported,
      z.strictObject({
        supported: z.literal(true),
        default: z
          .discriminatedUnion('type', [
            z.strictObject({ type: z.literal('toggle'), value: z.boolean() }),
            z.strictObject({ type: z.literal('effort'), value: effort }),
            z.strictObject({ type: z.literal('budget'), value: z.number() }),
          ])
          .optional(),
        toggle: flag,
        effort: z.array(effort).optional(),
        budget: z
          .strictObject({
            min: z.number().optional(),
            max: z.number().optional(),
          })
          .optional(),
      }),
    ])
    .optional(),
  cache: z
    .union([
      z.literal(false),
      z
        .strictObject({
          implicit: z.union([z.literal(true), cacheDetails]).optional(),
          explicit: z
            .union([
              z.literal(true),
              cacheDetails.extend({
                max_breakpoints: positive.optional(),
                targets: z
                  .array(z.enum(['tools', 'system', 'messages']))
                  .optional(),
              }),
            ])
            .optional(),
        })
        .refine(
          (value) =>
            value.implicit !== undefined || value.explicit !== undefined,
          'Specify a cache kind',
        ),
    ])
    .optional(),
  structured_output: flag,
  temperature: flag,
  top_p: flag,
  top_k: flag,
  system_updates: flag,
  effort_updates: flag,
  store: flag,
  stream_usage: flag,
  prompt_cache_key: flag,
  service_tier: z.array(serviceTier).optional(),
  batch: flag,
});

export const limitSchema = z.strictObject({
  context: positive.optional(),
  input: positive.optional(),
  output: positive.optional(),
  request_bytes: positive.optional(),
  image: z
    .strictObject({
      max_per_message: positive.optional(),
      max_per_request: positive.optional(),
      max_bytes: positive.optional(),
      min_width: positive.optional(),
      min_height: positive.optional(),
      max_width: positive.optional(),
      max_height: positive.optional(),
    })
    .optional(),
  pdf: z
    .strictObject({
      max_per_request: positive.optional(),
      max_bytes: positive.optional(),
      max_pages: positive.optional(),
    })
    .optional(),
});

export const parametersSchema = z.strictObject({
  total_billions: z.number().positive().optional(),
  active_billions: z.number().positive().optional(),
  architecture: text.optional(),
});
export const specsSchema = z.strictObject({
  image: z
    .strictObject({
      generation: flag,
      editing: flag,
      multi_reference: flag,
      aspect_ratios: strings.optional(),
      documented_sizes: z
        .array(z.strictObject({ width: positive, height: positive }))
        .optional(),
      max_pixels: positive.optional(),
      max_reference_images: positive.optional(),
      max_bytes: positive.optional(),
    })
    .optional(),
  video: z
    .strictObject({
      duration_seconds: z
        .union([z.number().positive(), z.array(z.number().positive())])
        .optional(),
      fps: z
        .union([z.number().positive(), z.array(z.number().positive())])
        .optional(),
      max_width: positive.optional(),
      max_height: positive.optional(),
    })
    .optional(),
  audio: z
    .strictObject({
      channels: positive.optional(),
      sample_rate_hz: positive.optional(),
      duration_seconds: z.number().positive().optional(),
    })
    .optional(),
  embedding: z
    .strictObject({
      dimensions: z.union([positive, z.array(positive)]).optional(),
      max_input_tokens: positive.optional(),
      mrl: flag,
    })
    .optional(),
  rerank: z
    .strictObject({
      max_input_tokens: positive.optional(),
      max_documents: positive.optional(),
      max_query_tokens: positive.optional(),
    })
    .optional(),
});
export const sourceSchema = z.strictObject({
  url,
  checked_at: z.iso.date().optional(),
  fields: strings.optional(),
});
export const linksSchema = z.array(
  z.strictObject({
    url,
    label: text.optional(),
    type: z
      .enum([
        'announcement',
        'blog',
        'docs',
        'license',
        'model_card',
        'paper',
        'weights',
        'other',
      ])
      .optional(),
  }),
);
export const weightsSchema = z.array(
  z.strictObject({
    url,
    label: text.optional(),
    format: text.optional(),
    quantization: text.optional(),
  }),
);
export const benchmarksSchema = z.array(
  z.strictObject({
    name: text,
    score: z.union([z.number(), text]),
    metric: text.optional(),
    harness: text.optional(),
    variant: text.optional(),
    dataset: text.optional(),
    version: text.optional(),
    source: url.optional(),
    date: date.optional(),
  }),
);
const documentation = {
  name: text,
  icon: iconSchema.optional(),
  website: url.optional(),
};
export const developerSchema = z.strictObject({
  schema: z.literal(SCHEMA_VERSION),
  ...documentation,
  description: text.optional(),
});
const identity = {
  name: text,
  type: modelTypeSchema,
  family: text.optional(),
  description: text.optional(),
  open_weights: flag,
  license: text.optional(),
  knowledge: date.optional(),
  release_date: date.optional(),
  last_updated: date.optional(),
  status: z.enum(['active', 'alpha', 'beta', 'deprecated']).optional(),
  modalities: modalitiesSchema,
  capabilities: capabilitiesSchema,
  limit: limitSchema.optional(),
};
export const modelSchema = z.strictObject({
  schema: z.literal(SCHEMA_VERSION),
  ...identity,
  icon: iconSchema.optional(),
  languages: strings.optional(),
  parameters: parametersSchema.optional(),
  specs: specsSchema.optional(),
  benchmarks: benchmarksSchema.optional(),
  links: linksSchema.optional(),
  weights: weightsSchema.optional(),
  sources: z.array(sourceSchema).optional(),
});
export const providerSchema = z.strictObject({
  schema: z.literal(SCHEMA_VERSION),
  ...documentation,
  doc: url.optional(),
  api: endpoint.optional(),
  env: strings.optional(),
  npm: text.optional(),
  opencodeai: text.optional(),
});

const apiProtocol = z.enum([
  'chat-completions',
  'responses',
  'messages',
  'converse',
  'generate-content',
  'interactions',
  'cohere-chat',
  'systemone',
  'decisions',
  'gemini-decisions',
  'evaluate',
  'workers-ai-run',
  'images',
  'videos',
  'realtime',
  'live',
  'bidi-generate-content',
  'bidi-generate-music',
  'rerank',
  'speech',
  'transcriptions',
  'embeddings',
  'embed-content',
  'predict',
  'contextualized-embeddings',
  'invoke-model',
  'start-async-invoke',
  'invoke-model-with-bidirectional-stream',
  'fim',
  'moderations',
  'ocr',
]);
const sdk = z.strictObject({
  aisdk: text.optional(),
  opencodeai: text.optional(),
});
export const apiSchema = z.partialRecord(
  apiProtocol,
  z.strictObject({
    base_url: endpoint.optional(),
    path: z
      .string()
      .regex(/^\/[!-~]*$/)
      .optional(),
    sdk: sdk.optional(),
    compatibility: z
      .strictObject({
        reasoning_field: z
          .enum([
            'reasoning',
            'reasoning_content',
            'reasoning_text',
            'reasoning_details',
          ])
          .optional(),
        max_tokens_field: z
          .enum(['max_completion_tokens', 'max_tokens'])
          .optional(),
        media_input: z.enum(['assets', 'state', 'root']).optional(),
      })
      .optional(),
    capabilities: z
      .strictObject({
        system_updates: flag,
        effort_updates: flag,
        tools: toolDetails.optional(),
      })
      .optional(),
  }),
);
export type ApiProtocolV2 = z.infer<typeof apiProtocol>;

const conditionValue = z.union([text, z.number(), z.boolean()]);
const comparable = z.union([text, z.number()]);
const condition = z.union([
  z.strictObject({ equals: conditionValue }),
  z.strictObject({ in: z.array(conditionValue) }),
  z.strictObject({ gt: comparable }),
  z.strictObject({ gte: comparable }),
  z.strictObject({ lt: comparable }),
  z.strictObject({ lte: comparable }),
  z.strictObject({ min_items: z.int().nonnegative() }),
]);
function choiceCondition<T extends z.ZodType>(choice: T) {
  return z.union([
    z.strictObject({ equals: choice }),
    z.strictObject({ in: z.array(choice) }),
  ]);
}
const conditions = z
  .strictObject({
    context: condition,
    duration: condition,
    megapixels: condition,
    input_images: condition,
    service_tier: choiceCondition(serviceTier),
    region: condition,
    date: condition,
    utc_days: choiceCondition(
      z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
    ),
    utc_hours: condition,
    holiday: choiceCondition(z.enum(['CN', 'US', 'CA'])),
    thinking: condition,
    resolution: condition,
    quality: condition,
    aspect_ratio: condition,
    generate_audio: condition,
    mode: condition,
    input_video: condition,
    fps: condition,
    steps: condition,
    search_context_size: choiceCondition(z.enum(['low', 'medium', 'high'])),
    speaker_labels: condition,
    keyterms_prompt: condition,
    domain: condition,
    websocket: condition,
    style: condition,
    voice_control: condition,
    batch: z.strictObject({ equals: z.boolean() }),
  })
  .partial();
type CostWhen = z.infer<typeof conditions> & {
  all?: CostWhen[];
  any?: CostWhen[];
  not?: CostWhen;
};
const when: z.ZodType<CostWhen> = z.lazy(() =>
  conditions.extend({
    all: z.array(when).optional(),
    any: z.array(when).optional(),
    not: when.optional(),
  }),
);
type Factor = number | { [key: string]: Factor };
const factor: z.ZodType<Factor> = z.lazy(() =>
  z.union([amount, z.record(text, factor)]),
);
const unit = z.enum([
  'token',
  'character',
  'image',
  'megapixel',
  'second',
  'minute',
]);
const cachePrices = z.strictObject({
  read: amount.optional(),
  write: z.union([amount, z.record(duration, amount)]).optional(),
  storage: amount.optional(),
});
const inputPrices = z.strictObject({
  price: amount,
  cache: cachePrices.extend({ explicit: cachePrices.optional() }).optional(),
});
const outputPrices = z.strictObject({
  price: amount,
  reasoning: amount.optional(),
});
const webPrices = z.strictObject({ price: amount });
const modalityCost = z.strictObject({
  input: inputPrices
    .extend({
      unit: unit.optional(),
      overrides: z.array(inputPrices.partial().extend({ when })).optional(),
    })
    .optional(),
  output: outputPrices
    .extend({
      unit: unit.optional(),
      overrides: z.array(outputPrices.partial().extend({ when })).optional(),
    })
    .optional(),
});
export const costSchema = z.strictObject({
  text: modalityCost.optional(),
  image: modalityCost.optional(),
  audio: modalityCost.optional(),
  video: modalityCost.optional(),
  web_search: webPrices
    .extend({
      overrides: z.array(webPrices.partial().extend({ when })).optional(),
    })
    .optional(),
  multipliers: z.array(z.strictObject({ when, factor })).optional(),
});
type TomlValue =
  | string
  | boolean
  | number
  | TomlValue[]
  | { [key: string]: TomlValue };
const tomlValue: z.ZodType<TomlValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.boolean(),
    z.number(),
    z.array(tomlValue),
    z.record(z.string(), tomlValue),
  ]),
);
const experimental = z
  .object({
    modes: z
      .record(
        text,
        z.strictObject({
          service_tier: serviceTier.optional(),
          cost: costSchema.optional(),
          capabilities: capabilitiesSchema.optional(),
          body: z.record(z.string(), tomlValue).optional(),
          headers: z.record(z.string(), z.string()).optional(),
        }),
      )
      .optional(),
  })
  .catchall(tomlValue);

const providerOverrides = z.strictObject(identity).partial();
export const providerModelOverridesSchema = providerOverrides.extend({
  model: canonicalModelIdSchema.optional(),
  modalities: modalitiesSchema.partial().optional(),
  // Explicit exclusions keep a host from inheriting a limit or capability it doesn't advertise.
  omit: z
    .array(
      z
        .string()
        .regex(
          /^(?:limit(?:\.(?:context|input|output|request_bytes|image|pdf)(?:\.[a-z_]+)?)?|capabilities(?:\.[a-z_]+){1,3})$/,
        ),
    )
    .optional(),
  api: apiSchema.optional(),
  recommended_api: apiProtocol.optional(),
  cost: costSchema.optional(),
  experimental: experimental.optional(),
  sources: z.array(sourceSchema).optional(),
});
export const providerModelSchema = providerModelOverridesSchema
  .extend({
    schema: z.literal(SCHEMA_VERSION),
    provider_model_id: text.optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.model && (!value.name || !value.type)) {
      ctx.addIssue({
        code: 'custom',
        path: ['model'],
        message: 'Specify a base model or a standalone name and type',
      });
    }
    if (
      value.recommended_api &&
      !Object.hasOwn(value.api ?? {}, value.recommended_api)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['recommended_api'],
        message: 'Recommended API must name one of this listing’s API tables',
      });
    }
    if (value.omit?.length && !value.model) {
      ctx.addIssue({
        code: 'custom',
        path: ['omit'],
        message:
          'Only listings with a canonical model can omit inherited fields',
      });
    }
  });
export const aliasesSchema = z.record(text, canonicalModelIdSchema);
export const createLogoMappingSchema = (icon: typeof iconSchema) =>
  z.strictObject({
    models: z.record(canonicalModelIdSchema, icon).optional(),
    families: z.record(text, icon).optional(),
    developers: z.record(safeSegmentSchema, icon).optional(),
  });
export const logoMappingSchema = createLogoMappingSchema(iconSchema);

export type DeveloperFile = z.infer<typeof developerSchema>;
export type ModelFile = z.infer<typeof modelSchema>;
export type ProviderFile = z.infer<typeof providerSchema>;
export type ProviderModelFile = z.infer<typeof providerModelSchema>;
export type ProviderModelOverridesV2 = z.infer<
  typeof providerModelOverridesSchema
>;
export type LogoMapping = z.infer<typeof logoMappingSchema>;
