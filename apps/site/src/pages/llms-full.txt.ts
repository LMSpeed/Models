import { localePath, locales, messages, siteUrl } from '../lib/catalogue';

export const GET = () =>
  new Response(
    `# LMSpeed Models full catalog

> Each catalog lists the complete set of models and providers and links to their v2 cards and shards. Credit LMSpeed and retain original field sources.

${locales.map((locale) => `- [${messages[locale].title}](${siteUrl}${localePath(locale)}index.md)`).join('\n')}
`,
    {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        link: `<${siteUrl}/>; rel="canonical"`,
      },
    },
  );
