import { AuthenticatedTemplate, UnauthenticatedTemplate, useMsal } from '@azure/msal-react';
import { SERVICES } from '@hub/shared';
import { Activity, LayoutDashboard, ScrollText, ShieldCheck } from 'lucide-react';
import { Fragment, lazy, Suspense, useCallback, useEffect, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { dashboardClient } from './data/client';
import { BrandMark } from './components/BrandMark';
import { ServiceLogo } from './components/ServiceLogo';
import { ShellTopbar } from './components/ShellTopbar';
import { StatePanel } from './components';
import SignIn from './pages/SignIn';

const Overview = lazy(() => import('./pages/Overview'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const ServicePage = lazy(() => import('./pages/ServicePage'));
const Insights = lazy(() => import('./pages/Insights'));
const AuditLog = lazy(() => import('./pages/AuditLog'));
const ConfigurationChecks = lazy(() => import('./pages/ConfigurationChecks'));

const groups = [...new Set(SERVICES.map((s) => s.group))];
const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'on' : '');

interface OnboardingData {
  tenantStatus: 'pending' | 'active' | 'revoked';
  hasRole: boolean;
  consentUrl: string;
  tenantName?: string;
}

function RouteFallback() {
  return <StatePanel state="loading" />;
}

function TenantGate({ children }: { children: (props: { onSignOut: () => void; setupWarning?: string }) => ReactNode }) {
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

  return <>{children({ onSignOut: signOut, setupWarning })}</>;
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

function Shell({ onSignOut, setupWarning }: { onSignOut: () => void; setupWarning?: string }) {
  const { instance, accounts } = useMsal();
  const account = instance.getActiveAccount() ?? accounts[0];

  return (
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
            </Fragment>
          ))}
        </nav>
      </aside>

      <div className="content">
        <ShellTopbar
          displayName={account?.name}
          username={account?.username}
          onSignOut={onSignOut}
        />

        {dashboardClient.isDemo && (
          <div className="demo-banner" role="status">Demo mode: showing sample tenant data.</div>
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
  );
}

export default function App() {
  return (
    <>
      <UnauthenticatedTemplate>
        <SignIn />
      </UnauthenticatedTemplate>

      <AuthenticatedTemplate>
        <TenantGate>
          {({ onSignOut, setupWarning }) => (
            <Shell onSignOut={onSignOut} setupWarning={setupWarning} />
          )}
        </TenantGate>
      </AuthenticatedTemplate>
    </>
  );
}
