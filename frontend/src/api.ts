import { apiScopes, msal } from './msal';

export async function api<T>(path: string, method = 'GET'): Promise<T> {
  const account = msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  const { accessToken } = await msal
    .acquireTokenSilent({ scopes: apiScopes, account })
    .catch(() => msal.acquireTokenPopup({ scopes: apiScopes }));
  const apiBase = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
const res = await fetch(`${apiBase}/api${path}`, {
  method,
  headers: { Authorization: `Bearer ${accessToken}` },
});
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? res.statusText);
  return res.json() as Promise<T>;
}
