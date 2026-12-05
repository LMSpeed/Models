import type { GetStaticPaths, InferGetStaticPropsType } from 'astro';
import { localePath, locales, siteUrl } from '../../lib/catalogue';
import { catalogueMarkdown } from '../../lib/markdown';

export const getStaticPaths = (() =>
  locales.map((locale) => ({
    params: { locale: locale === 'en' ? undefined : locale },
    props: { locale },
  }))) satisfies GetStaticPaths;

export const GET = ({
  props: { locale },
}: {
  props: InferGetStaticPropsType<typeof getStaticPaths>;
}) =>
  new Response(catalogueMarkdown(locale), {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      link: `<${siteUrl}${localePath(locale)}>; rel="canonical"`,
    },
  });
