import { AuthenticatedTemplate, UnauthenticatedTemplate, useMsal } from '@azure/msal-react';
import { SERVICES } from '@hub/shared';
import { LayoutDashboard, UserSearch } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { dashboardClient } from './data/client';
import { BrandMark } from './components/BrandMark';
import { ServiceLogo } from './components/ServiceLogo';
import { ShellTopbar } from './components/ShellTopbar';
import Overview from './pages/Overview';
import Onboarding from './pages/Onboarding';
import ServicePage from './pages/ServicePage';
import SignIn from './pages/SignIn';
import UserLookup from './pages/UserLookup';

const groups = [...new Set(SERVICES.map((s) => s.group))];
const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'on' : '');

interface OnboardingData {
  tenantStatus: 'pending' | 'active' | 'revoked';
  hasRole: boolean;
  consentUrl: string;
}

function TenantGate({ children }: { children: ReactNode }) {
  const { instance, accounts } = useMsal();
  const location = useLocation();

  const setupQuery = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => api<OnboardingData>('/onboarding'),
    retry: 1,
    refetchOnWindowFocus: true,
  });

  const account = instance.getActiveAccount() ?? accounts[0];
  const consentFailed = new URLSearchParams(location.search).get('consent') === 'failed';

  const signOut = () => instance.logoutPopup({ account });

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

  if (setupQuery.error || !setupQuery.data) {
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
      <Onboarding
        setup={setup}
        accountName={account?.name ?? undefined}
        accountUsername={account?.username}
        onRefresh={() => { void setupQuery.refetch(); }}
        onSignOut={signOut}
        busy={setupQuery.isFetching}
        error={consentFailed ? 'Microsoft did not complete the admin consent process. Ask an administrator to review the request and try again.' : undefined}
      />
    );
  }

  return <>{children}</>;
}

function Shell() {
  const { instance, accounts } = useMsal();
  const account = instance.getActiveAccount() ?? accounts[0];

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <BrandMark plain />
          <div>
            M365 Tenant Hub
            <small>Multi-tenant admin insights</small>
          </div>
        </div>

        <nav className="nav" aria-label="Services">
          <div className="lbl">Main</div>
          <NavLink to="/" end className={active}>
            <LayoutDashboard />
            <span>Overview</span>
          </NavLink>
          <NavLink to="/lookup" className={active}>
            <UserSearch />
            <span>User lookup</span>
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
                  <span className="nav-service-logo" aria-hidden>
                    <ServiceLogo service={service.key} size={20} />
                  </span>
                  <span>{service.label}</span>
                </NavLink>
              ))}
            </Fragment>
          ))}
        </nav>

        <div className="side-promo">
          <h5>Tenant insights</h5>
          <p>Snapshot-based health and configuration across your Microsoft 365 workloads.</p>
        </div>
      </aside>

      <div className="content">
        <ShellTopbar
          displayName={account?.name}
          username={account?.username}
          onSignOut={() => instance.logoutPopup({ account })}
        />

        {dashboardClient.isDemo && (
          <div className="demo-banner" role="status">Demo data — illustrative only; not live tenant information.</div>
        )}
        <main className="main">
          <Routes>
            <Route path="/" element={<Overview />} />
            <Route path="/lookup" element={<UserLookup />} />
            <Route path="/:key" element={<ServicePage />} />
          </Routes>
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
          <Shell />
        </TenantGate>
      </AuthenticatedTemplate>
    </>
  );
}
