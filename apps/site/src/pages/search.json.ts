import { searchIndex } from '../lib/directory-data';

export const GET = () => Response.json(searchIndex());
