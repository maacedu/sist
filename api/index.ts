import { handleServerlessApiRequest } from '../src/lib/serverlessApi';

export async function GET(request: Request): Promise<Response> {
  return handleServerlessApiRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleServerlessApiRequest(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleServerlessApiRequest(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleServerlessApiRequest(request);
}
