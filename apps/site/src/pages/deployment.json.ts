import { deploymentMetadata } from '@lmspeed/models-publish';

export const GET = () => Response.json(deploymentMetadata());
