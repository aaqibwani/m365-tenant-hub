import { apiScopes, msal } from './msal';

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  const { accessToken } = await msal
    .acquireTokenSilent({ scopes: apiScopes, account })
    .catch(() => msal.acquireTokenPopup({ scopes: apiScopes }));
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
      'Could not reach the API. On Render free tier the service may be waking up—wait a minute, open /healthz, then try again.',
    );
  }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? res.statusText);
  return res.json() as Promise<T>;
}
