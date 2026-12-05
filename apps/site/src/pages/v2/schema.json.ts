import { artifacts } from '@lmspeed/models-publish';

export const GET = () => Response.json(artifacts.schema);
