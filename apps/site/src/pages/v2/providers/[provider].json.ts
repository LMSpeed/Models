import { artifacts } from '@lmspeed/models-publish';
import type { APIRoute, GetStaticPaths } from 'astro';

export const getStaticPaths = (() =>
  Object.keys(artifacts.providerShards).map((provider) => ({
    params: { provider },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ params }) => {
  const id = params.provider ?? '';
  return Object.hasOwn(artifacts.providerShards, id)
    ? Response.json(artifacts.providerShards[id])
    : new Response(null, { status: 404 });
};
