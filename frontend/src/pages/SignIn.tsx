import { useMsal } from '@azure/msal-react';
import { useState } from 'react';
import { BrandMark } from '../components/BrandMark';
import { apiScopes } from '../msal';

function MicrosoftGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden>
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

export default function SignIn() {
  const { instance } = useMsal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const signIn = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await instance.loginPopup({ scopes: apiScopes });
      instance.setActiveAccount(result.account);
    } catch (e) {
      if ((e as { errorCode?: string })?.errorCode === 'user_cancelled') {
        setError('');
        return;
      }
      setError((e as Error)?.message || 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <aside className="auth-hero" aria-hidden>
        <div className="auth-quote">
          <p className="auth-quote-kicker">M365 Tenant Hub</p>
          <p className="auth-quote-text">
            Service health, configuration checks, and audit activity across Exchange, Teams, SharePoint, and Entra ID.
          </p>
        </div>
      </aside>

      <main className="auth-form-panel">
        <div className="auth-form-inner">
          <div className="auth-brand-row">
            <BrandMark plain />
            <span className="auth-brand-name">M365 Tenant Hub</span>
          </div>

          <h1 className="auth-title">Sign in</h1>
          <p className="auth-lead">Use your organization&apos;s Microsoft 365 account.</p>

          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          <button
            type="button"
            className="button primary auth-submit"
            onClick={signIn}
            disabled={busy}
          >
            <MicrosoftGlyph />
            {busy ? 'Signing in…' : 'Sign in with Microsoft'}
          </button>
        </div>

        <p className="auth-footer">
          M365 Tenant Hub
        </p>
      </main>
    </div>
  );
}