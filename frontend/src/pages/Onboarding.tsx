import { Check, Copy, ExternalLink, LockKeyhole, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BrandMark } from '../components/BrandMark';
import { safeConsentUrl } from '../msal';

interface OnboardingData {
  tenantStatus: 'pending' | 'active' | 'revoked';
  hasRole: boolean;
  consentUrl: string;
}

interface Props {
  setup: OnboardingData;
  accountName?: string;
  accountUsername?: string;
  onRefresh: () => void;
  onSignOut: () => void;
  busy?: boolean;
  error?: string;
}

export default function Onboarding({
  setup,
  accountName,
  accountUsername,
  onRefresh,
  onSignOut,
  busy = false,
  error,
}: Props) {
  const connected = setup.tenantStatus === 'active';
  const revoked = setup.tenantStatus === 'revoked';
  const hasRole = setup.hasRole;
  const ready = connected && hasRole;
  const validConsentUrl = safeConsentUrl(setup.consentUrl);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<number>();

  useEffect(() => () => {
    window.clearTimeout(copyTimerRef.current);
  }, []);

  const copyConsentLink = async () => {
    if (!validConsentUrl) {
      setCopyState('failed');
      return;
    }
    window.clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(validConsentUrl);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    copyTimerRef.current = window.setTimeout(() => setCopyState('idle'), 2500);
  };

  const steps = [
    { label: 'Sign in', done: true },
    { label: 'Admin consent', done: connected },
    { label: 'Role assignment', done: hasRole },
    { label: 'Setup complete', done: ready },
  ];

  return (
    <main className="onboarding">
      <header className="onboard-top">
        <div className="brand">
          <BrandMark plain />
          <b>M365 Tenant Hub</b>
        </div>

        <div className="user-area">
          <div className="user-meta">
            <b>{accountName || 'Signed-in user'}</b>
            <small>{accountUsername || ''}</small>
          </div>
          <button className="button" type="button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <div className="onboard-body">
        <h1>Connect your Microsoft 365 tenant</h1>
        <p className="lead">
          Your organization must approve application access, and your account
          must have the required dashboard role.
        </p>

        <div className="stepper">
          {steps.map((step, index) => (
            <div
              className={`step ${step.done ? 'done' : index === 1 && !connected ? 'current' : index === 2 && connected ? 'current' : ''}`}
              key={step.label}
            >
              <span>{step.done ? <Check size={16} /> : index + 1}</span>
              <div>
                <b>{step.label}</b>
                <small>{step.done ? 'Done' : 'Pending'}</small>
              </div>
            </div>
          ))}
        </div>

        <div className="onboard-columns">
          <section className="card onboard-status">
            {revoked ? (
              <>
                <LockKeyhole size={24} />
                <h2>Tenant access has been revoked</h2>
                <p>
                  M365 Tenant Hub is not currently authorized for this
                  organization. Contact your Microsoft 365 administrator.
                </p>
              </>
            ) : !connected ? (
              <>
                <span className="status review">Action required</span>
                <h2>Your organization hasn't approved access yet</h2>
                <p>
                  A tenant administrator must grant admin consent before
                  M365 Tenant Hub can collect organization data.
                </p>

                {validConsentUrl ? (
                  <a
                    className="button primary"
                    href={validConsentUrl}
                  >
                    Continue to Microsoft admin consent
                    <ExternalLink size={15} aria-hidden="true" />
                  </a>
                ) : (
                  <div className="state-panel failed" role="alert">
                    <b>Invalid consent link</b>
                    <p>The admin consent link could not be verified. Contact your application administrator.</p>
                  </div>
                )}

                <p className="caption">
                  You will return to M365 Tenant Hub after Microsoft processes
                  the consent request. The tenant status will then be checked
                  again.
                </p>

                <div className="not-admin">
                  <b>Not a tenant administrator?</b>
                  <p>
                    Ask your organization's administrator to open the consent
                    link. You can share the actual link generated for your
                    tenant.
                  </p>
                  <button
                    className="button"
                    type="button"
                    onClick={copyConsentLink}
                    disabled={!validConsentUrl}
                  >
                    {copyState === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    {copyState === 'copied'
                      ? 'Consent link copied'
                      : copyState === 'failed'
                        ? 'Copy failed — try again'
                        : 'Copy consent link'}
                  </button>
                  <span className="vh" role="status" aria-live="polite">
                    {copyState === 'copied'
                      ? 'Consent link copied to clipboard.'
                      : copyState === 'failed'
                        ? 'Could not copy consent link.'
                        : ''}
                  </span>
                </div>
              </>
            ) : !hasRole ? (
              <>
                <span className="status action">Role assignment required</span>
                <h2>Your organization is connected</h2>
                <p>
                  Admin consent has been granted. Your signed-in account still
                  needs the <b>Hub.Reader</b> application role to access the
                  dashboard.
                </p>

                <ol>
                  <li>Open Microsoft Entra ID in the Azure portal.</li>
                  <li>Go to Enterprise applications.</li>
                  <li>Open M365 Tenant Hub.</li>
                  <li>Select Users and groups, then Add user/group.</li>
                  <li>Assign the <b>Hub.Reader</b> role to this account.</li>
                </ol>

                <p className="caption">
                  After the role is assigned, sign out and sign in again so
                  Microsoft issues a token containing the updated role.
                </p>
              </>
            ) : (
              <>
                <span className="status healthy">Connected</span>
                <h2>Your organization is ready</h2>
                <p>
                  Tenant consent and your dashboard role have both been
                  verified. You can now access the M365 Tenant Hub overview.
                </p>
              </>
            )}

            {error && (
              <div className="state-panel failed" role="alert">
                <b>Setup check failed</b>
                <p>{error}</p>
              </div>
            )}

            {!revoked && (
              <button
                className="button"
                type="button"
                onClick={onRefresh}
                disabled={busy}
              >
                <RefreshCw size={15} className={busy ? 'spin' : ''} />
                {busy ? 'Checking…' : 'Check setup again'}
              </button>
            )}

            <div className="status-lines">
              <div>
                <span>Tenant connection</span>
                <b>{revoked ? 'Revoked' : connected ? 'Connected' : 'Pending'}</b>
              </div>
              <div>
                <span>Admin consent</span>
                <b>{connected ? 'Granted' : 'Not granted'}</b>
              </div>
              <div>
                <span>Your role</span>
                <b>{hasRole ? 'Hub.Reader' : 'Not assigned'}</b>
              </div>
            </div>
          </section>

          <aside className="card permissions">
            <h2>Access and permissions</h2>
            <p>
              M365 Tenant Hub uses Microsoft Graph application permissions
              configured by the application administrator. A tenant
              administrator must approve them.
            </p>
            <div className="permission">
              <b>Administrator consent</b>
              <small>
                Authorizes the application's configured permissions for the
                organization.
              </small>
            </div>
            <div className="permission">
              <b>Hub.Reader</b>
              <small>
                Controls which signed-in users can access the dashboard.
              </small>
            </div>
            <p className="caption">
              The exact Graph permissions are determined by the Entra
              application registration, not by this screen.
            </p>
          </aside>
        </div>
      </div>
    </main>
  );
}
