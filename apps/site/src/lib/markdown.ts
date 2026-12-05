import { catalog } from '@lmspeed/models-publish';
import {
  catalogueRows,
  displayNumber,
  type Locale,
  localePath,
  messages,
  modelPath,
  providerPath,
  siteUrl,
} from './catalogue';

const cell = (value: string) =>
  value.replaceAll('|', '\\|').replaceAll('\n', ' ');

export function catalogueMarkdown(locale: Locale) {
  const t = messages[locale];
  const canonical = `${siteUrl}${localePath(locale)}`;
  const rows = catalogueRows(catalog.modelCards).map((model) => {
    const developer = catalog.models.developers[model.id.split('/')[0]];
    return [
      `[${model.name}](${modelPath(model.id)})`,
      developer.name,
      t.types[model.type],
      model.modalities.input.join(', ') || '—',
      model.modalities.output.join(', ') || '—',
      displayNumber(model.limit?.context, locale),
      displayNumber(model.limit?.output, locale),
      model.parameters?.total_billions === undefined
        ? '—'
        : `${model.parameters.total_billions}B`,
      String(model.providers.length),
      model.sources
        ?.map(
          (source) =>
            `[${new URL(source.url).hostname || source.url}](<${source.url}>)`,
        )
        .join(', ') || '—',
    ]
      .map(cell)
      .join(' | ');
  });
  const headers = [
    t.model,
    t.developer,
    t.type,
    t.input,
    t.output,
    t.context,
    t.maxOutput,
    t.parameters,
    t.providers,
    t.sources,
  ];
  const providers = Object.values(catalog.index.providers).map(
    (provider) =>
      `- [${provider.name}](${providerPath(provider.id)}) · ${provider.modelCount} ${t.showing}`,
  );

  return `# ${t.title}

> LMSpeed · ${canonical}

${t.description}

Build: ${catalog.api.buildHash}

## ${t.models}

${headers.join(' | ')}
${headers.map(() => '---').join(' | ')}
${rows.join('\n')}

${t.unit}

## ${t.providers}

${providers.join('\n')}

${t.priceNote}

## ${t.readDocs}

${t.docsDescription}

- [API v2](/v2/api.json)
- [models.json](/v2/models.json)
- [index.json](/v2/index.json)
- [JSON Schema](/v2/schema.json)
- [${t.coverage}](/coverage/models-dev.json)
- [${t.licenses}](/licenses/models-dev.txt)

${t.attribution}
`;
}
