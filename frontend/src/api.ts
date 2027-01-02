import { InteractionRequiredAuthError } from '@azure/msal-browser';
import { apiScopes, msal } from './msal';

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

let interactiveTokenPromise: Promise<string> | null = null;

async function getAccessToken(): Promise<string> {
  const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  try {
    const { accessToken } = await msal.acquireTokenSilent({ scopes: apiScopes, account });
    return accessToken;
  } catch (err) {
    if (!(err instanceof InteractionRequiredAuthError)) throw err;
    if (!interactiveTokenPromise) {
      interactiveTokenPromise = msal
        .acquireTokenPopup({ scopes: apiScopes, account })
        .then((res) => res.accessToken)
        .finally(() => {
          interactiveTokenPromise = null;
        });
    }
    return interactiveTokenPromise;
  }
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const accessToken = await getAccessToken();
  const apiBase = import.meta.env.DEV
    ? ''
    : (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
  let res: Response;
  try {
    res = await fetch(`${apiBase}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${accessToken}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(
      'Could not reach the API. The service may be temporarily unavailable. Wait a moment and try again.',
    );
  }
  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
    const message = typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error
      : res.statusText || `Request failed (${res.status})`;
    throw new ApiError(message, res.status, typeof payload?.code === 'string' ? payload.code : undefined);
  }
  return res.json() as Promise<T>;
}
