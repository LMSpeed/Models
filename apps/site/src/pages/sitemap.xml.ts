import { localePath, locales, siteUrl } from '../lib/catalogue';

export const GET = () => {
  const alternates = [
    ...locales.map(
      (locale) =>
        `<xhtml:link rel="alternate" hreflang="${locale}" href="${siteUrl}${localePath(locale)}"/>`,
    ),
    `<xhtml:link rel="alternate" hreflang="x-default" href="${siteUrl}/"/>`,
  ].join('');
  const urls = locales.map(
    (locale) =>
      `<url><loc>${siteUrl}${localePath(locale)}</loc>${alternates}</url>`,
  );
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls.join('')}</urlset>`,
    { headers: { 'content-type': 'application/xml' } },
  );
};
