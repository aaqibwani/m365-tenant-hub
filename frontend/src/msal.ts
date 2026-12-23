import { PublicClientApplication } from '@azure/msal-browser';

const rawClientId = import.meta.env.VITE_CLIENT_ID;
const clientId = typeof rawClientId === 'string' ? rawClientId.trim() : '';

export const msalConfigError = clientId
  ? null
  : 'Missing VITE_CLIENT_ID configuration. Set the Microsoft Entra application client ID and reload the app.';

export const apiScopes = clientId ? [`api://${clientId}/access_as_user`] : [];

export function safeConsentUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'login.microsoftonline.com'
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

// The organizations authority lets users from any Entra tenant sign in to this multitenant app.
export const msal = new PublicClientApplication({
  auth: {
    clientId,
    authority: 'https://login.microsoftonline.com/organizations',
    redirectUri: window.location.origin,
  },
  cache: { cacheLocation: 'sessionStorage' },
});
