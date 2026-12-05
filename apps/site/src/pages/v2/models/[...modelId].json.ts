import { artifacts } from '@lmspeed/models-publish';
import type { APIRoute, GetStaticPaths } from 'astro';

export const getStaticPaths = (() =>
  Object.keys(artifacts.modelCards).map((modelId) => ({
    params: { modelId },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ params }) => {
  const id = params.modelId ?? '';
  return Object.hasOwn(artifacts.modelCards, id)
    ? Response.json(artifacts.modelCards[id])
    : new Response(null, { status: 404 });
};
