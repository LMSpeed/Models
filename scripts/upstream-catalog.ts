import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  aliasesSchema,
  canonicalJson,
  createIconSchema,
  developerSchema,
  hashText,
  isEndpointTemplate,
  isRecord,
  isUpstreamIconSlug,
  leadingTomlComments,
  loadLobeHubIconSlugs,
  modelSchema,
  normalizeAsciiUrl,
  parseToml,
  providerModelSchema,
  providerSchema,
  SCHEMA_VERSION,
  strictAsciiUrl,
  toSafeModelRelPath,
} from '../packages/core/src/index';
import { normalizeUpstreamSvg } from '../packages/publish/src/logos';
import type { UpstreamState } from './catalog-coverage';

export const repository = 'https://github.com/anomalyco/models.dev';
export const specsUrl = 'https://lmspeed.net/api/v1/model-specs';
const developerAliases: Record<string, string> = {
  pruna: 'pruna-ai',
  ltx: 'lightricks',
  sensenova: 'sensetime',
  kling: 'kuaishou',
  'alibaba-mnn-team': 'alibaba',
};
// Use product marks for catalog families and company/service marks for entities.
const iconAliases: Record<string, string> = {
  '302ai': 'ai302',
  agnes: 'agnesai',
  'aion-labs': 'aionlabs',
  'aleph-alpha': 'alephalpha',
  allenai: 'ai2',
  amazon: 'aws',
  'amazon-bedrock': 'bedrock',
  'amazon-bedrock-mantle': 'bedrock',
  amd: 'amdradeoncloud',
  'amd-tokenlab': 'amdradeoncloud',
  'arcee-ai': 'arcee',
  'azure-cognitive-services': 'azure',
  bailing: 'ling',
  'black-forest-labs': 'flux',
  bria: 'briaai',
  byteplus: 'volcengine',
  'bytedance-seed': 'bytedance',
  'cline-pass': 'cline',
  'cloudflare-workers-ai': 'cloudflare',
  'cloudflare-ai-gateway': 'cloudflare',
  databricks: 'dbrx',
  'dots-studio': 'dotsstudio',
  'fireworks-ai': 'fireworks',
  'fish-audio': 'fishaudio',
  'github-copilot': 'copilot',
  'github-models': 'github',
  'google-vertex': 'vertexai',
  'google-vertex-anthropic': 'vertexai',
  'google-ai-plan': 'google',
  'hugging-face': 'huggingface',
  'huawei-maas': 'huaweicloud',
  iflytek: 'spark',
  inclusionai: 'antgroup',
  'inference-coop': 'inference',
  'inference-net': 'inference',
  'io-net': 'ionet',
  kilo: 'kilocode',
  klingai: 'kling',
  kuaishou: 'kling',
  'llmgateway-providers': 'llmgateway',
  meituan: 'longcat',
  'mistral-ai': 'mistral',
  moonshotai: 'moonshot',
  'moonshotai-cn': 'moonshot',
  'novita-ai': 'novita',
  'ollama-cloud': 'ollama',
  'openai-chatgpt': 'openai',
  'openai-codex': 'openai',
  'opencode-go': 'opencode',
  'perplexity-agent': 'perplexity',
  'pruna-ai': 'prunaai',
  'qiniu-ai': 'qiniu',
  paddlepaddle: 'baidu',
  rekaai: 'reka',
  'sakana-ai': 'sakana',
  sensetime: 'sensenova',
  siliconflow: 'siliconcloud',
  'siliconflow-cn': 'siliconcloud',
  'snowflake-cortex': 'snowflake',
  stabilityai: 'stability',
  'stepfun-ai': 'stepfun',
  'stepfun-ai-step-plan': 'stepfun',
  'stepfun-step-plan': 'stepfun',
  'together-ai': 'together',
  togetherai: 'together',
  typesafe: 'typesafeai',
  'vercel-ai-gateway': 'vercel',
  'vllm-sr': 'vllm',
  'volcengine-coding-plan': 'volcengine',
  voyageai: 'voyage',
  'wafer.ai': 'wafer',
  watsonx: 'ibm',
  xiaomi: 'xiaomimimo',
  'zai-coding-plan': 'zai',
  zhipuai: 'zai',
  'zhipuai-coding-plan': 'zai',
};
const providerIconAliases: Record<string, string> = {
  alibaba: 'alibabacloud',
  'alibaba-cn': 'alibabacloud',
};
const providerPlanIcons: [RegExp, string][] = [
  [/^alibaba-(?:coding|token)-plan(?:-|$)/, 'alibabacloud'],
  [/^kimi-code-plan(?:-|$)/, 'kimi'],
  [/^minimax-(?:cn|coding-plan)(?:-|$)/, 'minimax'],
  [/^tencent-(?:coding-plan|token-plan|tokenhub)(?:-|$)/, 'tencentcloud'],
  [/^xiaomi-token-plan(?:-|$)/, 'xiaomimimo'],
];
const upstreamIconAliases: Record<string, string> = {
  abacusai: 'abacus',
  'munito-eu': 'munito',
  ovh: 'ovhcloud',
  'sarvam-ai': 'sarvam',
  subquadratic: 'subq',
  'umans-ai-coding-plan': 'umans-ai',
};
const availableIcons = loadLobeHubIconSlugs();
const annotations = new Map<string, number>();

function counted(reason: string): void {
  annotations.set(reason, (annotations.get(reason) ?? 0) + 1);
}

type LogoDirectory = 'labs' | 'providers';

export function createUpstreamLogoImporter(upstream: string) {
  const assets = new Map<string, string>();
  const byContent = new Map<string, string>();
  const unsafe = new Set<string>();

  function iconFor(
    directory: LogoDirectory,
    id: string,
    name: string,
    original = id,
  ) {
    const lobeHub = [
      directory === 'providers' ? providerIconAliases[id] : undefined,
      directory === 'providers'
        ? providerPlanIcons.find(([pattern]) => pattern.test(id))?.[1]
        : undefined,
      iconAliases[id],
      id,
      name.toLowerCase().replace(/[^a-z0-9]/g, ''),
    ].find((slug) => slug !== undefined && availableIcons.has(slug));
    if (lobeHub) return lobeHub;

    const slug = Object.hasOwn(upstreamIconAliases, id)
      ? upstreamIconAliases[id]
      : id;
    if (!isUpstreamIconSlug(slug) || availableIcons.has(slug)) return;
    if (assets.has(slug)) return slug;
    const alternate = directory === 'labs' ? 'providers' : 'labs';
    for (const [kind, key] of [
      [directory, slug],
      [directory, original],
      [alternate, slug],
    ] as const) {
      if (!isUpstreamIconSlug(key) || availableIcons.has(key)) continue;
      const file = join(upstream, kind, key, 'logo.svg');
      if (
        unsafe.has(file) ||
        !lstatSync(file, { throwIfNoEntry: false })?.isFile()
      )
        continue;
      const raw = readFileSync(file, 'utf8');
      let svg: string;
      try {
        svg = normalizeUpstreamSvg(raw);
      } catch {
        unsafe.add(file);
        continue;
      }
      const duplicate = byContent.get(svg);
      if (duplicate) return duplicate;
      assets.set(slug, svg);
      byContent.set(svg, slug);
      return slug;
    }
  }

  return { assets, iconFor, unsafe };
}

function importedIconSchema(slug?: string) {
  return (slug ? z.literal(slug) : createIconSchema(availableIcons)).optional();
}

function developerId(id: string): string {
  return toSafeModelRelPath(
    Object.hasOwn(developerAliases, id) ? developerAliases[id] : id,
  );
}

function upstreamTomls(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      if (entry.isDirectory()) {
        return upstreamTomls(join(directory, entry.name)).map(
          (path) => `${entry.name}/${path}`,
        );
      }
      return entry.name.endsWith('.toml') ? [entry.name] : [];
    })
    .sort();
}

function readUpstream(root: string, path: string) {
  const text = readFileSync(join(root, path), 'utf8');
  return { value: parseToml(text), comments: leadingTomlComments(text) };
}

function checked<T>(path: string, schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new Error(`${path}: ${z.prettifyError(result.error)}`);
  return result.data;
}

function normalizeUpstreamUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeUpstreamUrls);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (
        typeof child !== 'string' ||
        !['url', 'source', 'website', 'doc', 'api', 'base_url'].includes(key)
      ) {
        return [key, normalizeUpstreamUrls(child)];
      }
      if (strictAsciiUrl(child) || isEndpointTemplate(child))
        return [key, child];
      counted('Normalized upstream URLs');
      return [key, normalizeAsciiUrl(child)];
    }),
  );
}

function positiveLimits(
  value: unknown,
  zeroPaths: string[],
  path = 'limit',
): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, number]) => {
      const child = `${path}.${key}`;
      if (number === 0) {
        counted('Zero limit sentinels removed');
        zeroPaths.push(child);
        return [];
      }
      return [[key, positiveLimits(number, zeroPaths, child)]];
    }),
  );
}

function normalizedLimits(value: unknown, zeros: string[] = []) {
  if (value === undefined) return {};
  const limits = positiveLimits(value, zeros);
  return { limit: limits };
}

type Draft = {
  value: Record<string, unknown>;
  comments?: string;
  upstream?: Record<string, unknown>;
};

const tasks: Record<string, string> = {
  'text-generation': 'chat',
  'image-generation': 'image',
  'image-editing': 'image',
  'video-generation': 'video',
  embedding: 'embedding',
  rerank: 'reranking',
  decision: 'decision',
  'speech-to-text': 'transcription',
  'text-to-speech': 'speech',
  realtime: 'realtime',
  extraction: 'extraction',
  'audio-generation': 'audio',
};

const stringList = z.array(z.string().min(1));
const specsResponse = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  data: z.object({
    developers: z.record(
      z.string(),
      z.object({
        name: z.string().min(1),
        website: z.string().nullish(),
        description: z.string().nullish(),
      }),
    ),
    models: z.record(
      z.string(),
      z.object({
        developerId: z.string().min(1),
        name: z.string().min(1),
        type: z.string().optional(),
        tasks: stringList,
        familyId: z.string().nullish(),
        description: z.string().nullish(),
        openWeights: z.boolean().nullish(),
        modelLicense: z.string().nullish(),
        knowledgeCutoff: z.string().nullish(),
        releaseDate: z.string().nullish(),
        lastUpdated: z.string().nullish(),
        architecture: z.string().nullish(),
        languages: stringList.nullish(),
        externalIds: z.record(z.string(), stringList).optional(),
        modalities: z.object({
          input: stringList.nullish(),
          output: stringList.nullish(),
        }),
        fileFormats: z
          .object({ input: stringList.nullish(), output: stringList.nullish() })
          .optional(),
        capabilities: z.record(z.string(), z.unknown()),
        specs: z.record(z.string(), z.unknown()),
        parameters: z.record(z.string(), z.unknown()).optional(),
        sources: z.array(
          z.object({
            url: z.string(),
            checkedAt: z.string().optional(),
            fields: stringList.optional(),
          }),
        ),
        links: z.array(z.record(z.string(), z.string())).optional(),
        weights: z.array(z.record(z.string(), z.string())).optional(),
      }),
    ),
    aliases: z.object({
      models: z.array(
        z.object({
          canonicalId: z.string(),
          routeKey: z.string(),
          value: z.string(),
        }),
      ),
    }),
  }),
});
type SpecModel = z.infer<typeof specsResponse>['data']['models'][string];

function cleaned(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, item]) => item !== undefined && item !== null && item !== '',
    ),
  );
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && value > 0 ? value : undefined;
}

function snakeCase(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

const specFieldNames: Record<string, string> = {
  framesPerSecond: 'fps',
  widthPixels: 'width',
  heightPixels: 'height',
};
function specFieldName(field: string): string {
  return specFieldNames[field] ?? snakeCase(field);
}

function renameSpecs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renameSpecs);
  if (!isRecord(value)) return value;
  return cleaned(
    Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        specFieldName(key),
        renameSpecs(item),
      ]),
    ),
  );
}

function resolveSpecModalities(
  model: SpecModel,
  kind: 'input' | 'output',
  citedFields?: Set<string>,
): string[] {
  const cited = (field: string) =>
    !citedFields || citedFields.has(`/${field}/${kind}`);
  const formats = cited('fileFormats') ? (model.fileFormats?.[kind] ?? []) : [];
  const modalities = cited('modalities') ? (model.modalities[kind] ?? []) : [];
  const values = modalities.flatMap((modality) => {
    if (modality === 'document')
      return formats.filter((format) => format.startsWith('application/'));
    if (
      modality === 'reranking' ||
      modality === 'embedding' ||
      modality === 'decision'
    ) {
      return kind === 'output' ? [modality] : [];
    }
    if (!['image', 'video', 'audio', 'text'].includes(modality)) return [];
    return formats.some((format) => format.startsWith(`${modality}/`))
      ? []
      : [modality];
  });
  return [...new Set([...values, ...formats])];
}

const sourceFieldNames: Record<string, string> = {
  '/tasks': '/type',
  '/fileFormats/input': '/modalities/input',
  '/fileFormats/output': '/modalities/output',
  '/specs/document/maxBytes': '/limit/pdf/max_bytes',
  '/specs/document/maxPages': '/limit/pdf/max_pages',
  '/developerId': '',
  '/familyId': '/family',
  '/openWeights': '/open_weights',
  '/modelLicense': '/license',
  '/knowledgeCutoff': '/knowledge',
  '/releaseDate': '/release_date',
  '/lastUpdated': '/last_updated',
  '/architecture': '/parameters/architecture',
  '/specs/text/contextWindowTokens': '/limit/context',
  '/specs/text/maxInputTokens': '/limit/input',
  '/specs/text/maxOutputTokens': '/limit/output',
  '/capabilities/toolCalling': '/capabilities/tools/supported',
  '/capabilities/reasoning': '/capabilities/reasoning/supported',
};

function readField(model: unknown, pointer: string): unknown {
  let value = model;
  for (const key of pointer.slice(1).split('/')) {
    if (isRecord(value) && Object.hasOwn(value, key)) value = value[key];
    else if (Array.isArray(value) && /^\d+$/.test(key))
      value = value[Number(key)];
    else return undefined;
  }
  return value;
}

function sourceFacts(
  model: SpecModel,
  candidate: Record<string, unknown>,
  independent: SpecModel['sources'],
) {
  const grouped = new Map<
    string,
    { url: string; checked_at?: string; fields: Set<string> }
  >();
  for (const source of independent) {
    const url = normalizeAsciiUrl(source.url);
    const date = z.iso.date().safeParse(source.checkedAt);
    const checked_at = date.success ? date.data : undefined;
    const key = `${url}\n${checked_at ?? ''}`;
    const group = grouped.get(key) ?? {
      url,
      checked_at,
      fields: new Set<string>(),
    };
    for (const field of source.fields ?? []) {
      const mapped =
        sourceFieldNames[field] ??
        field.split('/').map(specFieldName).join('/');
      const raw = readField(model, field);
      if (
        mapped &&
        raw != null &&
        !(
          mapped.startsWith('/modalities/') &&
          (!Array.isArray(raw) || !raw.length)
        ) &&
        readField(candidate, mapped) !== undefined
      )
        group.fields.add(mapped);
    }
    if (!source.fields?.length || group.fields.size) grouped.set(key, group);
  }
  return [...grouped.values()]
    .map(({ fields, ...source }) => ({
      ...source,
      ...(fields.size ? { fields: [...fields].sort() } : {}),
    }))
    .sort((a, b) => (a.url < b.url ? -1 : Number(a.url > b.url)));
}

function lmspeedExtensions(model: SpecModel) {
  const parameters = cleaned({
    total_billions: positive(model.parameters?.totalBillions),
    active_billions: positive(model.parameters?.activeBillions),
    architecture: model.architecture,
  });
  const specs = Object.fromEntries(
    ['image', 'video', 'audio', 'embedding', 'rerank'].flatMap((type) => {
      const values = renameSpecs(model.specs[type]);
      return isRecord(values) && Object.keys(values).length
        ? [[type, values]]
        : [];
    }),
  );
  return {
    ...(Object.keys(parameters).length ? { parameters } : {}),
    ...(Object.keys(specs).length ? { specs } : {}),
    ...(model.languages?.length ? { languages: model.languages } : {}),
  };
}

function lmspeedProjection(
  model: SpecModel,
  extensions: ReturnType<typeof lmspeedExtensions>,
) {
  const type =
    model.type ?? model.tasks.map((task) => tasks[task]).find(Boolean);
  if (!type) return;
  const input = resolveSpecModalities(model, 'input');
  const output = resolveSpecModalities(model, 'output');
  const text = isRecord(model.specs.text) ? model.specs.text : {};
  const document = isRecord(model.specs.document) ? model.specs.document : {};
  const pdf = cleaned({
    max_bytes: positive(document.maxBytes),
    max_pages: positive(document.maxPages),
  });
  const limit = cleaned({
    context: positive(text.contextWindowTokens),
    input: positive(text.maxInputTokens),
    output: positive(text.maxOutputTokens),
    pdf: Object.keys(pdf).length ? pdf : undefined,
  });
  const { reasoning, toolCalling, temperature, topP, topK } =
    model.capabilities;
  return cleaned({
    schema: SCHEMA_VERSION,
    name: model.name,
    type,
    family: model.familyId,
    description: model.description,
    open_weights: model.openWeights,
    license: publishedLicense(model.modelLicense),
    knowledge: model.knowledgeCutoff,
    release_date: model.releaseDate,
    last_updated: model.lastUpdated,
    modalities: { input, output },
    capabilities: cleaned({
      reasoning:
        typeof reasoning === 'boolean' ? { supported: reasoning } : undefined,
      tools:
        typeof toolCalling === 'boolean'
          ? { supported: toolCalling }
          : undefined,
      temperature,
      top_p: topP,
      top_k: topK,
    }),
    limit: Object.keys(limit).length ? limit : undefined,
    links: model.links?.length ? normalizeUpstreamUrls(model.links) : undefined,
    weights: model.weights?.length
      ? normalizeUpstreamUrls(model.weights)
      : undefined,
    ...extensions,
  });
}

function publishedLicense(value: SpecModel['modelLicense']) {
  const name = value?.trim();
  const missing =
    /^(?:(?:licen[cs]e(?: is)? )?(?:unknown|unspecified|unpublished|unavailable|undisclosed|not (?:yet )?(?:published|specified|stated|disclosed|provided|listed|available|released|found))\b|no (?:public |published |stated |explicit )*(?:weight |model )?licen[cs]e\b|(?:n\/a|none|tbd)(?:[.\s]|$))/i;
  const access =
    /^(?:(?:open|closed)[ -]weights?[.!]?$|(?:proprietary api|not a public general api)\b)/i;
  return name && !missing.test(name) && !access.test(name) ? name : undefined;
}

function qualifiesAsExtra(
  model: SpecModel,
  extensions: ReturnType<typeof lmspeedExtensions>,
  candidate: Record<string, unknown>,
) {
  const hasSpecs =
    resolveSpecModalities(model, 'input').length ||
    resolveSpecModalities(model, 'output').length ||
    extensions.parameters ||
    extensions.specs;
  return hasSpecs || (candidate.limit && model.description);
}

function mergeModalities(current: unknown[], evidence: unknown[]) {
  const values = [...new Set([...current, ...evidence])];
  return values.filter(
    (kind) =>
      typeof kind === 'string' &&
      (current.includes(kind) ||
        !values.some(
          (format) =>
            typeof format === 'string' && format.startsWith(`${kind}/`),
        )),
  );
}

function enrichModel(
  existing: Record<string, unknown> | undefined,
  candidate: Record<string, unknown>,
  spec: SpecModel,
) {
  const independent = spec.sources.filter(
    (source) =>
      source.url !== repository && !source.url.startsWith(`${repository}/`),
  );
  if (existing) {
    const fields = new Set(
      independent.flatMap((source) => source.fields ?? []),
    );
    candidate = {
      ...candidate,
      modalities: {
        input: resolveSpecModalities(spec, 'input', fields),
        output: resolveSpecModalities(spec, 'output', fields),
      },
    };
  }
  const sources = sourceFacts(spec, candidate, independent);
  const cited = new Set(sources.flatMap((source) => source.fields ?? []));
  const reviewed = new Set(
    sources.flatMap((source) =>
      source.checked_at ? (source.fields ?? []) : [],
    ),
  );
  const publishedWeights =
    spec.weights?.some((weight) => Boolean(weight.url)) ||
    independent.some(
      (source) =>
        source.checkedAt &&
        source.fields?.includes('/openWeights') &&
        /^https:\/\/huggingface\.co\/[^/]+\/[^/?#]+\/?$/i.test(source.url),
    ) ||
    (reviewed.has('/license') &&
      typeof candidate.license === 'string' &&
      /^(?:mit|apache[ -]?2(?:\.0)?|bsd[ -][23][ -]clause|cc[ -]by[ -][a-z0-9.-]+)$/i.test(
        candidate.license,
      ));
  function merge(base: unknown, incoming: unknown, path: string): unknown {
    // Derived LMSpeed extensions may fill an absent spec. Replacing a known fact requires field evidence.
    if (
      base === undefined &&
      (path === '/languages' ||
        path.startsWith('/parameters/') ||
        path.startsWith('/specs/'))
    )
      return incoming;
    if (cited.has(path)) {
      if (
        path.startsWith('/modalities/') &&
        Array.isArray(base) &&
        Array.isArray(incoming)
      )
        return mergeModalities(base, incoming);
      if (base === undefined) return incoming;
      if (
        path === '/open_weights' &&
        base === false &&
        incoming === true &&
        reviewed.has(path) &&
        publishedWeights
      )
        return true;
    }
    if (!isRecord(incoming)) return base;
    const result = isRecord(base) ? { ...base } : {};
    for (const [key, child] of Object.entries(incoming)) {
      const merged = merge(result[key], child, `${path}/${key}`);
      if (merged !== undefined) result[key] = merged;
    }
    return Object.keys(result).length ? result : base;
  }
  const merged = existing ? merge(existing, candidate, '') : { ...candidate };
  if (!isRecord(merged)) throw new Error('Expected a model record');
  const result = merged;
  const matches = (path: string) => {
    const incoming = readField(candidate, path);
    const value = readField(result, path);
    if (value === undefined) return false;
    if (
      path === '/license' &&
      typeof incoming === 'string' &&
      typeof value === 'string'
    )
      return (
        incoming.toLowerCase().replace(/[ -]/g, '') ===
        value.toLowerCase().replace(/[ -]/g, '')
      );
    if (
      path.startsWith('/modalities/') &&
      Array.isArray(value) &&
      Array.isArray(incoming)
    )
      return incoming.every(
        (kind) =>
          value.includes(kind) ||
          value.some(
            (format) =>
              typeof format === 'string' && format.startsWith(`${kind}/`),
          ),
      );
    return canonicalJson(value) === canonicalJson(incoming);
  };
  const valid = sources.flatMap((source) => {
    if (!source.fields) return [source];
    const fields = source.fields.filter(matches);
    return fields.length ? [{ ...source, fields }] : [];
  });
  const retained = (
    Array.isArray(existing?.sources) ? existing.sources : []
  ).flatMap((source) => {
    if (!isRecord(source) || !Array.isArray(source.fields)) return [source];
    const fields = source.fields.filter(
      (field) =>
        typeof field === 'string' &&
        readField(result, field) !== undefined &&
        canonicalJson(readField(existing, field)) ===
          canonicalJson(readField(result, field)),
    );
    return fields.length ? [{ ...source, fields }] : [];
  });
  const combined = [...retained, ...valid];
  if (combined.length) result.sources = combined;
  else delete result.sources;
  return result;
}

function sdkDefaults(source: string): Record<string, string> {
  const block = source.match(
    /const DEFAULT_NPM_BASE_URLS: Record<string, string> = \{([\s\S]*?)\n\};/,
  )?.[1];
  if (block === undefined)
    throw new Error('Cannot find the models.dev SDK endpoint defaults');
  return Object.fromEntries(
    [...block.matchAll(/"([^"]+)":\s*"([^"]+)",/g)].map(([, name, url]) => [
      name,
      url,
    ]),
  );
}

const defaultProtocols: Record<string, string> = {
  '@ai-sdk/openai': 'responses',
  '@ai-sdk/azure': 'responses',
  '@ai-sdk/xai': 'responses',
  '@ai-sdk/anthropic': 'messages',
  '@ai-sdk/google-vertex/anthropic': 'messages',
  '@ai-sdk/amazon-bedrock': 'converse',
  '@ai-sdk/google': 'generate-content',
  '@ai-sdk/google-vertex': 'generate-content',
  '@ai-sdk/cohere': 'cohere-chat',
};

function inferredProtocol(
  provider: string,
  id: string,
  type: unknown,
  npm: string,
): string {
  if (type === 'decision') {
    if (provider === 'cloudflare-workers-ai') return 'workers-ai-run';
    if (provider === 'vercel') return 'decisions';
    return 'systemone';
  }
  if (npm === '@ai-sdk/amazon-bedrock/mantle')
    return id.includes('gpt-oss') ? 'chat-completions' : 'responses';
  return defaultProtocols[npm] ?? 'chat-completions';
}

function migrateProviderModel(
  raw: Record<string, unknown>,
  id: string,
  safePath: string,
  providerId: string,
  upstreamProvider: z.infer<typeof providerSchema>,
  baseId: string | undefined,
  base: Record<string, unknown> | undefined,
  defaults: Record<string, string>,
) {
  const { base_model, base_model_omit, v2_only, api, ...fields } = raw;
  if (base_model !== undefined && !baseId)
    throw new Error(
      `Cannot map base model ${String(base_model)} for ${providerId}/${id}`,
    );
  if (v2_only !== undefined) counted('V1 visibility markers removed');
  const zeroPaths: string[] = [];
  const limits = normalizedLimits(fields.limit, zeroPaths);
  const existingOmissions = Array.isArray(base_model_omit)
    ? base_model_omit
    : [];
  const omit = new Set<string>();
  if (base) {
    for (const path of zeroPaths) {
      let child: unknown = base;
      for (const key of path.split('.'))
        child = isRecord(child) ? child[key] : undefined;
      if (child !== undefined && child !== 0) omit.add(path);
    }
  }
  for (const path of existingOmissions) {
    if (typeof path !== 'string')
      throw new Error(`Invalid omission in ${providerId}/${id}`);
    if (path.startsWith('cost.') || path.startsWith('experimental.'))
      counted('V1-only pricing omissions removed');
    else
      omit.add(
        path === 'structured_output' ? 'capabilities.structured_output' : path,
      );
  }

  const npm = upstreamProvider.npm ?? '';
  const type = fields.type ?? base?.type ?? 'chat';
  const entries = isRecord(api)
    ? Object.entries(api)
    : [[inferredProtocol(providerId, id, type, npm), {}]];
  const table = Object.fromEntries(
    entries.map(([protocol, entry]) => {
      if (!isRecord(entry))
        throw new Error(`Invalid API table in ${providerId}/${id}`);
      const { legacy_shape, legacy_interleaved, ...clean } = entry;
      if (legacy_shape !== undefined) counted('V1 protocol markers removed');
      if (legacy_interleaved !== undefined)
        counted('V1 reasoning replay markers removed');
      const entryNpm =
        isRecord(clean.sdk) &&
        typeof clean.sdk.aisdk === 'string' &&
        clean.sdk.aisdk !== 'none'
          ? clean.sdk.aisdk
          : npm;
      const fallback = !upstreamProvider.api ? defaults[entryNpm] : undefined;
      return [
        protocol,
        { ...(fallback ? { base_url: fallback } : {}), ...clean },
      ];
    }),
  );
  const firstApi = isRecord(api) ? Object.keys(api)[0] : undefined;
  return normalizeUpstreamUrls({
    ...fields,
    ...limits,
    ...(baseId ? { model: baseId } : { type }),
    ...(safePath !== id ? { provider_model_id: id } : {}),
    ...(omit.size ? { omit: [...omit].sort() } : {}),
    api: table,
    ...(firstApi && entries.length > 1 && fields.recommended_api === undefined
      ? { recommended_api: firstApi }
      : {}),
  });
}

function buildCatalog(
  upstream: string,
  lmspeed: z.infer<typeof specsResponse>,
) {
  annotations.clear();
  const logos = createUpstreamLogoImporter(upstream);
  const drafts = new Map<string, Draft>();
  const canonical = new Map<string, string>();
  const aliases = new Map<string, string>();
  const ambiguous = new Set<string>();
  const assignAlias = (alias: string, target: string) => {
    if (
      alias === target ||
      drafts.has(`models/${alias}.toml`) ||
      ambiguous.has(alias)
    )
      return;
    const previous = aliases.get(alias);
    if (previous && previous !== target) {
      aliases.delete(alias);
      ambiguous.add(alias);
    } else aliases.set(alias, target);
  };
  function add(
    path: string,
    value: Record<string, unknown>,
    comments?: string,
    modelsDev = true,
  ): void {
    if (drafts.has(path)) throw new Error(`Destination collision: ${path}`);
    drafts.set(path, {
      value,
      comments,
      upstream: modelsDev ? value : undefined,
    });
  }
  function ensureDeveloper(original: string) {
    const id = developerId(original);
    const path = `developers/${id}.toml`;
    if (drafts.has(path)) return;
    const info =
      lmspeed.data.developers[id] ?? lmspeed.data.developers[original];
    const name = info?.name ?? original;
    const icon = logos.iconFor('labs', id, name, original);
    add(
      path,
      checked(
        path,
        developerSchema.extend({ icon: importedIconSchema(icon) }),
        cleaned({
          schema: SCHEMA_VERSION,
          name,
          icon,
          description: info?.description,
          website: info?.website ? normalizeAsciiUrl(info.website) : undefined,
        }),
      ),
      undefined,
      false,
    );
  }

  for (const input of upstreamTomls(join(upstream, 'labs'))) {
    const original = input.split('/')[0];
    const id = developerId(original);
    const path = `developers/${id}.toml`;
    const { value, comments } = readUpstream(upstream, `labs/${input}`);
    const info =
      lmspeed.data.developers[id] ?? lmspeed.data.developers[original];
    const name = value.name ?? info?.name ?? original;
    const icon = logos.iconFor('labs', id, String(name), original);
    add(
      path,
      checked(
        path,
        developerSchema.extend({ icon: importedIconSchema(icon) }),
        {
          ...value,
          name,
          ...(icon ? { icon } : {}),
          ...(info?.website
            ? { website: normalizeAsciiUrl(info.website) }
            : {}),
        },
      ),
      comments,
    );
  }

  for (const input of upstreamTomls(join(upstream, 'models'))) {
    const [developer, model] = input.slice(0, -5).split('/');
    const id = `${developerId(developer)}/${toSafeModelRelPath(model)}`;
    const path = `models/${id}.toml`;
    const { value, comments } = readUpstream(upstream, `models/${input}`);
    const { v2_only, ...fields } = value;
    if (v2_only !== undefined) counted('V1 visibility markers removed');
    ensureDeveloper(developer);
    add(
      path,
      checked(
        path,
        modelSchema,
        normalizeUpstreamUrls({
          ...fields,
          type: fields.type ?? 'chat',
          ...normalizedLimits(fields.limit),
        }),
      ),
      comments,
    );
    const original = input.slice(0, -5);
    canonical.set(original, id);
    assignAlias(original, id);
  }

  const lmspeedIds = new Map<string, string>();
  for (const [id, spec] of Object.entries(lmspeed.data.models).sort(
    ([a], [b]) => (a < b ? -1 : Number(a > b)),
  )) {
    if (spec.developerId === 'stealth') {
      counted('LMSpeed anonymous models skipped');
      continue;
    }
    const dev = developerId(spec.developerId);
    const proposed = `${dev}/${toSafeModelRelPath(id)}`;
    const external = spec.externalIds?.['models.dev'] ?? [];
    const matched = [
      ...new Set(external.flatMap((ref) => canonical.get(ref) ?? [])),
    ];
    const target = matched.includes(proposed)
      ? proposed
      : (matched[0] ?? proposed);
    const path = `models/${target}.toml`;
    const existing = drafts.get(path);
    const extensions = lmspeedExtensions(spec);
    const candidate = lmspeedProjection(spec, extensions);
    if (existing) {
      if (matched.length <= 1 && candidate) {
        existing.value = checked(
          path,
          modelSchema,
          enrichModel(existing.value, candidate, spec),
        );
      } else if (matched.length > 1)
        counted('LMSpeed ambiguous model enrichments skipped');
    } else {
      if (!candidate || !qualifiesAsExtra(spec, extensions, candidate)) {
        counted('LMSpeed models below the quality threshold');
        continue;
      }
      ensureDeveloper(spec.developerId);
      add(
        path,
        checked(path, modelSchema, enrichModel(undefined, candidate, spec)),
        undefined,
        false,
      );
    }
    lmspeedIds.set(id, target);
    assignAlias(id, target);
    assignAlias(`${spec.developerId}/${id}`, target);
    assignAlias(proposed, target);
    for (const ref of external) {
      assignAlias(ref, canonical.get(ref) ?? target);
      assignAlias(`models.dev/${ref}`, canonical.get(ref) ?? target);
    }
  }
  for (const { canonicalId, routeKey, value } of lmspeed.data.aliases.models) {
    const target = lmspeedIds.get(canonicalId);
    if (target) {
      assignAlias(routeKey, target);
      assignAlias(value, target);
    }
  }

  const defaults = sdkDefaults(
    readFileSync(join(upstream, 'packages/core/src/generate-v2.ts'), 'utf8'),
  );
  for (const providerId of readdirSync(join(upstream, 'providers'), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()) {
    const id = toSafeModelRelPath(providerId);
    const providerRoot = `providers/${providerId}`;
    const outputRoot = `providers/${id}`;
    const { value, comments } = readUpstream(
      upstream,
      `${providerRoot}/provider.toml`,
    );
    const { v1_alias, ...metadata } = value;
    if (v1_alias !== undefined) counted('V1 provider aliases removed');
    const icon = logos.iconFor(
      'providers',
      id,
      String(metadata.name),
      providerId,
    );
    const defaultUrl =
      typeof metadata.npm === 'string' ? defaults[metadata.npm] : undefined;
    const path = `${outputRoot}/provider.toml`;
    const provider = checked(
      path,
      providerSchema.extend({ icon: importedIconSchema(icon) }),
      normalizeUpstreamUrls({
        schema: SCHEMA_VERSION,
        ...(defaultUrl ? { api: defaultUrl } : {}),
        ...metadata,
        ...(icon ? { icon } : {}),
      }),
    );
    add(path, provider, comments);

    for (const file of upstreamTomls(join(upstream, providerRoot, 'models'))) {
      const providerModelId = file.slice(0, -5);
      const safePath = toSafeModelRelPath(providerModelId);
      const path = `${outputRoot}/models/${safePath}.toml`;
      const { value, comments } = readUpstream(
        upstream,
        `${providerRoot}/models/${file}`,
      );
      const baseId =
        typeof value.base_model === 'string'
          ? canonical.get(value.base_model)
          : undefined;
      const base = drafts.get(`models/${baseId}.toml`)?.value;
      const listing = migrateProviderModel(
        value,
        providerModelId,
        safePath,
        providerId,
        provider,
        baseId,
        base,
        defaults,
      );
      add(path, checked(path, providerModelSchema, listing), comments);
    }
  }

  add(
    'aliases.toml',
    aliasesSchema.parse(
      Object.fromEntries(
        [...aliases].filter(([id]) => !drafts.has(`models/${id}.toml`)),
      ),
    ),
    undefined,
    false,
  );
  if (logos.unsafe.size)
    annotations.set(
      'Unsafe or invalid upstream SVGs skipped',
      logos.unsafe.size,
    );
  return { drafts, logos: logos.assets, ambiguousAliases: ambiguous.size };
}

function snapshotFiles(drafts: Map<string, Draft>): UpstreamState['files'] {
  return Object.fromEntries(
    [...drafts].map(([path, { value, upstream }]) => {
      const keys = upstream && Object.keys(upstream).sort();
      // Preserve the exact models.dev baseline when reviewed enrichment changes a shared field.
      const baselineChanged =
        keys &&
        canonicalJson(upstream) !==
          canonicalJson(
            Object.fromEntries(keys.map((key) => [key, value[key]])),
          );
      return [
        path,
        {
          hash: hashText(canonicalJson(value)),
          value,
          ...(keys
            ? {
                modelsDev: baselineChanged
                  ? upstream
                  : keys.length === Object.keys(value).length
                    ? true
                    : keys,
              }
            : {}),
        },
      ];
    }),
  );
}

export async function fetchModelSpecs(
  source: string,
  // At most 4.5 minutes of the sync job's 10-minute budget.
  attemptTimeouts: readonly [number, number] = [90_000, 180_000],
) {
  let lastTimeout: Error | undefined;
  for (const timeoutMs of attemptTimeouts) {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(source, { signal });
      if (response.ok) return specsResponse.parse(await response.json());
      await response.body?.cancel();
      const error = new Error(
        `LMSpeed model specs returned HTTP ${response.status}`,
      );
      if (response.status !== 408 && response.status !== 504) throw error;
      lastTimeout = error;
    } catch (error) {
      if (!signal.aborted) throw error;
      lastTimeout = new Error(
        `LMSpeed model specs timed out after ${timeoutMs} ms`,
        {
          cause: error,
        },
      );
    }
  }
  throw lastTimeout;
}

export async function importUpstreamCatalog(
  modelsDevSource = repository,
  specsSource = specsUrl,
) {
  const upstream = mkdtempSync(join(tmpdir(), 'models-dev-src-'));
  try {
    const lmspeedFetch = fetchModelSpecs(specsSource);
    // Attach the rejection handler before cloning so either upstream failure is reported.
    const results = await Promise.allSettled([
      lmspeedFetch,
      new Promise<void>((resolve, reject) => {
        execFile(
          'git',
          [
            '-c',
            'core.symlinks=true',
            'clone',
            '--branch',
            'dev',
            '--depth',
            '1',
            modelsDevSource,
            upstream,
          ],
          { timeout: 120_000 },
          (error) => (error ? reject(error) : resolve()),
        );
      }),
    ]);
    for (const result of results)
      if (result.status === 'rejected') throw result.reason;
    const lmspeed = await lmspeedFetch;
    const modelsDevCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: upstream,
      encoding: 'utf8',
    }).trim();
    const { drafts, logos, ambiguousAliases } = buildCatalog(upstream, lmspeed);
    return {
      drafts,
      logos,
      ambiguousAliases,
      normalization: Object.fromEntries(
        [...annotations].sort(([a], [b]) => (a < b ? -1 : Number(a > b))),
      ),
      license: readFileSync(join(upstream, 'LICENSE'), 'utf8').trim(),
      state: {
        schemaVersion: SCHEMA_VERSION,
        modelsDevCommit,
        lmspeedSpecHash: lmspeed.sha256,
        files: snapshotFiles(drafts),
        logos: Object.fromEntries(
          [...logos].sort().map(([slug, svg]) => [slug, hashText(svg)]),
        ),
      } satisfies UpstreamState,
    };
  } finally {
    rmSync(upstream, { recursive: true, force: true });
  }
}
