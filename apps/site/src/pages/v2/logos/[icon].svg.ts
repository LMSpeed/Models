import { artifacts } from '@lmspeed/models-publish';
import type { APIRoute, GetStaticPaths } from 'astro';

export const getStaticPaths = (() =>
  Object.keys(artifacts.logos).map((icon) => ({
    params: { icon },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ params }) => {
  const icon = params.icon ?? '';
  return Object.hasOwn(artifacts.logos, icon)
    ? new Response(artifacts.logos[icon], {
        headers: { 'content-type': 'image/svg+xml' },
      })
    : new Response(null, { status: 404 });
};
