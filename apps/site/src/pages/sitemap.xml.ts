import { localePath, locales, sections, siteUrl } from '../lib/catalogue';

export const GET = () => {
  const urls = sections.flatMap((section) => {
    const href = (locale: (typeof locales)[number]) =>
      `${siteUrl}${localePath(locale, section)}`;
    const alternates = [
      ...locales.map(
        (locale) =>
          `<xhtml:link rel="alternate" hreflang="${locale}" href="${href(locale)}"/>`,
      ),
      `<xhtml:link rel="alternate" hreflang="x-default" href="${href('en')}"/>`,
    ].join('');
    return locales.map(
      (locale) => `<url><loc>${href(locale)}</loc>${alternates}</url>`,
    );
  });
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls.join('')}</urlset>`,
    { headers: { 'content-type': 'application/xml' } },
  );
};
