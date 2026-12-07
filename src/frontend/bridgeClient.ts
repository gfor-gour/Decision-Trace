import { invoke } from '@forge/bridge';

interface InvokeWithBody<T> {
  body: T;
  headers?: Record<string, string[]>;
  status?: number;
}

function isInvokeWithBody<T>(value: unknown): value is InvokeWithBody<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'body' in value &&
    'status' in value
  );
}

export async function callResolver<T>(
  functionKey: string,
  payload?: Record<string, unknown>
): Promise<T> {
  const response = await invoke<T>(functionKey, payload);
  if (isInvokeWithBody<T>(response)) {
    return response.body;
  }
  return response as T;
}
