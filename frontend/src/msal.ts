import { PublicClientApplication } from '@azure/msal-browser';

const clientId = import.meta.env.VITE_CLIENT_ID as string;

export const apiScopes = [`api://${clientId}/access_as_user`];

// The organizations authority lets users from any Entra tenant sign in to this multitenant app.
export const msal = new PublicClientApplication({
  auth: { clientId, authority: 'https://login.microsoftonline.com/organizations', redirectUri: window.location.origin },
  cache: { cacheLocation: 'sessionStorage' },
});
