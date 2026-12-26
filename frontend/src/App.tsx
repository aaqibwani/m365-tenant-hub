import { AuthenticatedTemplate, UnauthenticatedTemplate, useMsal } from '@azure/msal-react';
import { SERVICES } from '@hub/shared';
import { Activity, ExternalLink, LayoutDashboard, ScrollText, ShieldCheck } from 'lucide-react';
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { isDemoMode, setDemoMode, subscribeDemoMode } from './data/client';
import { BrandMark } from './components/BrandMark';
import { ServiceLogo } from './components/ServiceLogo';
import { ShellTopbar } from './components/ShellTopbar';
import { SessionContext, StatePanel } from './components';
import SignIn from './pages/SignIn';

const Overview = lazy(() => import('./pages/Overview'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const ServicePage = lazy(() => import('./pages/ServicePage'));
const Insights = lazy(() => import('./pages/Insights'));
const AuditLog = lazy(() => import('./pages/AuditLog'));
const ConfigurationChecks = lazy(() => import('./pages/ConfigurationChecks'));

const groups = [...new Set(SERVICES.map((s) => s.group))];
const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'on' : '');

const OPERATIONS_LINKS = [
  { label: 'Microsoft RCA', href: 'https://testconnectivity.microsoft.com/tests/exo' },
  { label: 'Microsoft Header Analyzer', href: 'https://mha.azurewebsites.net/' },
] as const;

interface OnboardingData {
  tenantStatus: 'pending' | 'active' | 'revoked';
  hasRole: boolean;
  consentUrl: string;
  tenantName?: string;
}

function RouteFallback() {
  return <StatePanel state="loading" />;
}

interface TenantGateRenderProps {
  onSignOut: () => void;
  setupWarning?: string;
  displayName?: string;
  username?: string;
  tenantName?: string;
}

function TenantGate({ children }: { children: (props: TenantGateRenderProps) => ReactNode }) {
  const { instance, accounts } = useMsal();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const setupQuery = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => api<OnboardingData>('/onboarding'),
    retry: 1,
    refetchOnWindowFocus: true,
  });

  const account = instance.getActiveAccount() ?? accounts[0];
  const consentParam = searchParams.get('consent');
  const consentFailed = consentParam === 'failed';

  const clearConsentParam = useCallback(() => {
    setSearchParams((prev) => {
      if (!prev.has('consent')) return prev;
      const next = new URLSearchParams(prev);
      next.delete('consent');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    const setup = setupQuery.data;
    if (!setup || !consentParam) return;
    if (
      (consentParam === 'granted' && setup.tenantStatus === 'active') ||
      (consentParam === 'failed' && setup.tenantStatus === 'active' && setup.hasRole)
    ) {
      clearConsentParam();
    }
  }, [consentParam, setupQuery.data, clearConsentParam]);

  const signOut = useCallback(() => {
    queryClient.clear();
    void instance.logoutPopup({ account }).catch(() => {
      // Ignore popup cancellation or transient sign-out errors.
    });
  }, [instance, account, queryClient]);

  if (setupQuery.isLoading) {
    return (
      <main className="main">
        <section className="card">
          <h1>Checking organization setup…</h1>
          <p className="sub">Verifying tenant connection and dashboard access.</p>
        </section>
      </main>
    );
  }

  if (!setupQuery.data) {
    return (
      <main className="main">
        <section className="card err" role="alert">
          <h1>Setup check failed</h1>
          <p>{(setupQuery.error as Error)?.message ?? 'Could not retrieve organization setup.'}</p>
          <button
            className="btn p"
            type="button"
            onClick={() => setupQuery.refetch()}
            disabled={setupQuery.isFetching}
          >
            {setupQuery.isFetching ? 'Checking…' : 'Try again'}
          </button>
          <button className="btn" type="button" onClick={signOut}>Sign out</button>
        </section>
      </main>
    );
  }

  const setup = setupQuery.data;

  if (setup.tenantStatus !== 'active' || !setup.hasRole) {
    return (
      <Suspense fallback={<main className="main"><RouteFallback /></main>}>
        <Onboarding
          setup={setup}
          accountName={account?.name ?? undefined}
          accountUsername={account?.username}
          onRefresh={() => {
            if (consentFailed) clearConsentParam();
            void setupQuery.refetch();
          }}
          onSignOut={signOut}
          busy={setupQuery.isFetching}
          error={
            consentFailed
              ? 'Microsoft did not complete the admin consent process. Ask an administrator to review the request and try again.'
              : setupQuery.error
                ? (setupQuery.error as Error).message
                : undefined
          }
        />
      </Suspense>
    );
  }

  const setupWarning = setupQuery.error
    ? 'Could not refresh organization setup status. Showing your last verified session.'
    : undefined;

  return (
    <>
      {children({
        onSignOut: signOut,
        setupWarning,
        displayName: account?.name,
        username: account?.username,
        tenantName: setup.tenantName,
      })}
    </>
  );
}

function NotFound() {
  return (
    <StatePanel
      state="empty"
      title="Page not found"
      description="The requested page does not exist."
      action={<Link className="text-link" to="/">Back to overview</Link>}
    />
  );
}

function Shell({
  onSignOut,
  setupWarning,
  isDemo = false,
  displayName,
  username,
  tenantName,
}: {
  onSignOut: () => void;
  setupWarning?: string;
  isDemo?: boolean;
  displayName?: string;
  username?: string;
  tenantName?: string;
}) {
  const session = useMemo(
    () => ({ isDemo, displayName, username, tenantName }),
    [isDemo, displayName, username, tenantName],
  );

  return (
    <SessionContext.Provider value={session}>
      <div className="app">
        <aside className="side">
          <div className="brand">
            <BrandMark plain />
            <span className="brand-name">M365 Tenant Hub</span>
          </div>

          <nav className="nav" aria-label="Services">
            <div className="lbl">Main</div>
            <NavLink to="/" end className={active}>
              <LayoutDashboard aria-hidden="true" />
              <span>Overview</span>
            </NavLink>
            <NavLink to="/insights" className={active}>
              <Activity aria-hidden="true" />
              <span>Insights</span>
            </NavLink>
            <NavLink to="/audit-log" className={active}>
              <ScrollText aria-hidden="true" />
              <span>Audit log</span>
            </NavLink>
            <NavLink to="/configuration-checks" className={active}>
              <ShieldCheck aria-hidden="true" />
              <span>Configuration checks</span>
            </NavLink>

            {groups.map((group) => (
              <Fragment key={group}>
                <div className="lbl">{group}</div>
                {SERVICES.filter((service) => service.group === group).map((service) => (
                  <NavLink
                    key={service.key}
                    to={`/${service.key}`}
                    className={active}
                  >
                    <span className="nav-service-logo" aria-hidden="true">
                      <ServiceLogo service={service.key} size={20} />
                    </span>
                    <span>{service.label}</span>
                  </NavLink>
                ))}
                {group === 'Operations' &&
                  OPERATIONS_LINKS.map((link) => (
                    <a
                      key={link.href}
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink aria-hidden="true" />
                      <span>{link.label}</span>
                    </a>
                  ))}
              </Fragment>
            ))}
          </nav>
        </aside>

        <div className="content">
          <ShellTopbar
            displayName={displayName}
            username={username}
            onSignOut={onSignOut}
            signOutLabel={isDemo ? 'Exit demo' : 'Sign out'}
          />

          {isDemo && (
            <div className="demo-banner" role="status">
              <span>
                <strong>Demo mode</strong> — exploring sample data for Contoso Electronics. No sign-in or tenant permissions required.
              </span>
              <button type="button" className="demo-banner-exit" onClick={onSignOut}>
                Exit demo &amp; sign in
              </button>
            </div>
          )}
          {setupWarning && (
            <div className="setup-warning-banner" role="alert">{setupWarning}</div>
          )}
          <main className="main">
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/" element={<Overview />} />
                <Route path="/insights" element={<Insights />} />
                <Route path="/audit-log" element={<AuditLog />} />
                <Route path="/configuration-checks" element={<ConfigurationChecks />} />
                <Route path="/:key" element={<ServicePage />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </main>
        </div>
      </div>
    </SessionContext.Provider>
  );
}

function MsalGate({ onStartDemo }: { onStartDemo: () => void }) {
  return (
    <>
      <UnauthenticatedTemplate>
        <SignIn onStartDemo={onStartDemo} />
      </UnauthenticatedTemplate>

      <AuthenticatedTemplate>
        <TenantGate>
          {({ onSignOut, setupWarning, displayName, username, tenantName }) => (
            <Shell
              onSignOut={onSignOut}
              setupWarning={setupWarning}
              displayName={displayName}
              username={username}
              tenantName={tenantName}
            />
          )}
        </TenantGate>
      </AuthenticatedTemplate>
    </>
  );
}

export default function App({ msalError }: { msalError?: string | null }) {
  const demo = useSyncExternalStore(subscribeDemoMode, isDemoMode);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();

  useEffect(() => {
    const next = new URLSearchParams(search);
    if (next.get('demo') !== 'true') return;
    setDemoMode(true);
    next.delete('demo');
    // setSearchParams would drop the hash.
    navigate({ pathname, search: next.toString(), hash }, { replace: true });
  }, [pathname, search, hash, navigate]);

  const startDemo = useCallback(() => {
    queryClient.clear();
    setDemoMode(true);
    navigate('/', { replace: true });
  }, [queryClient, navigate]);

  const exitDemo = useCallback(() => {
    queryClient.clear();
    setDemoMode(false);
    navigate('/', { replace: true });
  }, [queryClient, navigate]);

  if (demo) {
    return (
      <Shell
        isDemo
        displayName="Demo Operator"
        username="demo@contoso.com"
        tenantName="Contoso Electronics"
        onSignOut={exitDemo}
      />
    );
  }

  if (msalError) {
    return <SignIn onStartDemo={startDemo} msalError={msalError} />;
  }

  return <MsalGate onStartDemo={startDemo} />;
}
