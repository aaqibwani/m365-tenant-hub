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
        <div className="auth-hero-shapes">
          <span className="auth-shape auth-shape-a" />
          <span className="auth-shape auth-shape-b" />
          <span className="auth-shape auth-shape-c" />
          <span className="auth-shape auth-shape-d" />
        </div>
        <blockquote className="auth-quote">
          <p className="auth-quote-kicker">Microsoft 365 visibility</p>
          <p className="auth-quote-text">
            Snapshot-based health and configuration across Exchange, Teams, Entra ID,
            and the rest of your tenant — in one operations workspace.
          </p>
          <footer className="auth-quote-by">M365 Tenant Hub</footer>
        </blockquote>
      </aside>

      <main className="auth-form-panel">
        <div className="auth-form-inner">
          <div className="auth-brand-row">
            <BrandMark plain />
            <span className="auth-brand-name">M365 Tenant Hub</span>
          </div>

          <h1 className="auth-title">Welcome back!</h1>
          <p className="auth-lead">Sign in to continue to M365 Tenant Hub.</p>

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

          <p className="auth-hint caption">
            Use your organization&apos;s Microsoft 365 work or school account.
          </p>
        </div>

        <p className="auth-footer">
          © {new Date().getFullYear()} M365 Tenant Hub
        </p>
      </main>
    </div>
  );
}