import { artifacts } from '@lmspeed/models-publish';

export const GET = () =>
  new Response(artifacts.coverage, {
    headers: { 'content-type': 'application/json' },
  });
