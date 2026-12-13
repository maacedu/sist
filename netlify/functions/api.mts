import { handleServerlessApiRequest } from '../../src/lib/serverlessApi';

export default async function handler(req: Request): Promise<Response> {
  return handleServerlessApiRequest(req);
}
